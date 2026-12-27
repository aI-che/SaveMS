"""Layer 3 Reputation Orchestrator: strict domain-only async inspection."""

from __future__ import annotations

import asyncio
import time
from typing import Any
from urllib.parse import urlparse

from app.db.storage import Storage
from app.engine.rule_engine import (
    RISKY_TLDS,
    TLD_EXTRACTOR,
    URL_SHORTENERS,
    is_official_brand_domain,
)
from app.reputation.threat_intel import ThreatIntelIndex
from app.reputation.url_resolver import RedirectResult, resolve_redirect_chain
from app.reputation.whois_checker import WhoisChecker, score_domain_age


def _extract_host(raw: str) -> str:
    val = (raw or "").strip().lower()
    if not val:
        return ""
    if "://" not in val:
        val = f"https://{val}"
    parsed = urlparse(val)
    return (parsed.hostname or "").lower().rstrip(".")


class ReputationService:
    """Async domain-only infrastructure & reputation service (Layer 3)."""

    def __init__(self, storage: Storage, threat_intel: ThreatIntelIndex) -> None:
        self.storage = storage
        self.threat_intel = threat_intel
        self.whois_checker = WhoisChecker(storage)

    async def check_domains(
        self,
        domains: list[str],
        urls: list[str],
        live_lookup: bool = True,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()

        # Build deduplicated (domain, url) targets
        targets: list[tuple[str, str]] = []
        seen_hosts: set[str] = set()

        for u in urls:
            u_clean = (u or "").strip()
            if not u_clean:
                continue
            if not u_clean.lower().startswith(("http://", "https://")):
                u_clean = f"https://{u_clean}"
            host = _extract_host(u_clean)
            if host and host not in seen_hosts:
                seen_hosts.add(host)
                targets.append((host, u_clean))

        for d in domains:
            host = _extract_host(d)
            if host and host not in seen_hosts:
                seen_hosts.add(host)
                targets.append((host, f"https://{host}"))

        if not targets:
            return {
                "invoked": False,
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 3),
                "score": 0,
                "domains_checked": [],
            }

        results = await asyncio.gather(
            *(self._inspect_single(host, url, live_lookup=live_lookup) for host, url in targets)
        )

        overall_score = max((r["risk_score"] for r in results), default=0)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        return {
            "invoked": True,
            "latency_ms": latency_ms,
            "score": int(overall_score),
            "domains_checked": list(results),
        }

    async def _inspect_single(
        self,
        host: str,
        original_url: str,
        live_lookup: bool = True,
    ) -> dict[str, Any]:
        reasons: list[str] = []
        risk_score = 0

        # 1. Redirect resolution (only when live_lookup is True)
        if live_lookup:
            redir = await resolve_redirect_chain(original_url, max_hops=5, timeout_s=2.5)
        else:
            redir = RedirectResult(
                original_url=original_url,
                final_url=original_url,
                redirect_chain=[original_url],
                final_domain=host,
            )

        final_domain = redir.final_domain or host
        final_url = redir.final_url or original_url

        if redir.ssrf_blocked:
            reasons.append("Dahili/özel IP adresine yönlendirme engellendi (SSRF koruması)")
            risk_score += 45

        if len(redir.redirect_chain) > 1:
            hops = len(redir.redirect_chain) - 1
            if final_domain != host:
                reasons.append(f"Farklı hedefe yönlendirme ({hops} adım: {host} -> {final_domain})")
                risk_score += 18
            else:
                reasons.append(f"HTTP yönlendirme zinciri ({hops} adım)")
                risk_score += 6

        # 2. Threat Intelligence O(1) check on both initial and final domain/URL
        ti_hit, ti_source = self.threat_intel.check(final_domain, final_url)
        if not ti_hit and final_domain != host:
            ti_hit, ti_source = self.threat_intel.check(host, original_url)

        # 3. Official domain check (if NOT in threat intel)
        official_brand = is_official_brand_domain(final_domain)
        if official_brand and not ti_hit:
            whois_info = await self.whois_checker.lookup(final_domain, live_lookup=False)
            return {
                "domain": final_domain,
                "original_url": original_url,
                "final_url": final_url,
                "redirect_chain": redir.redirect_chain,
                "domain_age_days": whois_info.get("domain_age_days"),
                "whois_source": whois_info.get("whois_source", "offline_heuristic"),
                "registrar": whois_info.get("registrar"),
                "threat_intel_hit": False,
                "threat_intel_source": None,
                "risk_score": 0,
                "reasons": [f"Doğrulanmış resmi kurum/marka alanı ({official_brand})"],
            }

        # 4. WHOIS / RDAP domain age check
        whois_info = await self.whois_checker.lookup(
            final_domain,
            live_lookup=live_lookup and not redir.ssrf_blocked and not redir.nxdomain,
            timeout_s=2.5,
        )
        domain_age_days = whois_info.get("domain_age_days")
        whois_source = whois_info.get("whois_source", "offline_heuristic")
        registrar = whois_info.get("registrar")

        age_delta, age_reason = score_domain_age(domain_age_days)
        if age_reason:
            reasons.append(age_reason)
        risk_score += age_delta

        # 5. Structural domain heuristics for offline/unregistered domains
        ext = TLD_EXTRACTOR(final_domain)
        top_tld = ext.suffix.split(".")[-1].lower() if ext.suffix else ""
        reg_domain = f"{ext.domain}.{ext.suffix}".lower() if ext.domain and ext.suffix else final_domain

        if top_tld in RISKY_TLDS:
            risk_score += 24
            reasons.append(f"Riskli TLD uzantısı (.{top_tld})")

        if reg_domain in URL_SHORTENERS or final_domain in URL_SHORTENERS:
            risk_score += 20
            reasons.append(f"Kısa link servisi ({reg_domain})")

        if redir.nxdomain:
            risk_score += 28
            reasons.append("Kayıtsız veya DNS çözümlenemeyen alan adı (NXDOMAIN)")

        # 6. Threat Intel Hit override (highest authority)
        if ti_hit:
            risk_score = max(risk_score, 94)
            whois_source = "threat_feed" if whois_source == "offline_heuristic" else whois_source
            reasons.insert(0, f"Tehdit istihbaratı eşleşmesi ({ti_source})")

        if not reasons:
            reasons.append("Alan adı için bilinen tehdit kaydı bulunamadı")

        risk_score = max(0, min(100, int(round(risk_score))))

        return {
            "domain": final_domain,
            "original_url": original_url,
            "final_url": final_url,
            "redirect_chain": redir.redirect_chain,
            "domain_age_days": domain_age_days,
            "whois_source": whois_source,
            "registrar": registrar,
            "threat_intel_hit": ti_hit,
            "threat_intel_source": ti_source,
            "risk_score": risk_score,
            "reasons": reasons,
        }
