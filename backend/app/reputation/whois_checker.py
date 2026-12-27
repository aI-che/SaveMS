"""WHOIS / RDAP domain age checker with SQLite caching and graceful offline fallback."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

import httpx
import whois

from app.config import DOMAIN_CACHE_TTL_SECONDS
from app.db.storage import Storage
from app.engine.rule_engine import TLD_EXTRACTOR, is_official_brand_domain


def _parse_iso_datetime(val: Any) -> datetime | None:
    if isinstance(val, list):
        dates = [_parse_iso_datetime(v) for v in val]
        valid = [d for d in dates if d is not None]
        return min(valid) if valid else None
    if isinstance(val, datetime):
        return val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
    if isinstance(val, str):
        raw = val.strip()
        if not raw:
            return None
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
        for fmt in ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d-%b-%Y", "%Y.%m.%d"):
            try:
                return datetime.strptime(raw[:19], fmt).replace(tzinfo=timezone.utc)
            except ValueError:
                continue
    return None


def _extract_rdap_registrar(data: dict[str, Any]) -> str | None:
    entities = data.get("entities") or []
    for ent in entities:
        roles = [str(r).lower() for r in (ent.get("roles") or [])]
        if "registrar" in roles:
            vcard = ent.get("vcardArray")
            if isinstance(vcard, list) and len(vcard) >= 2 and isinstance(vcard[1], list):
                for item in vcard[1]:
                    if isinstance(item, list) and len(item) >= 4 and item[0] == "fn":
                        return str(item[3])
            handle = ent.get("handle")
            if handle:
                return str(handle)
    return None


async def _query_rdap(registered_domain: str, timeout_s: float = 2.5) -> dict[str, Any] | None:
    url = f"https://rdap.org/domain/{registered_domain}"
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=min(1.5, timeout_s)),
            follow_redirects=True,
        ) as client:
            resp = await client.get(
                url,
                headers={"Accept": "application/rdap+json, application/json"},
            )
            if resp.status_code != 200:
                return None
            data = resp.json()
    except Exception:
        return None

    created_dt: datetime | None = None
    for ev in data.get("events") or []:
        action = str(ev.get("eventAction", "")).lower()
        if action in ("registration", "registered", "created"):
            created_dt = _parse_iso_datetime(ev.get("eventDate"))
            if created_dt:
                break

    registrar = _extract_rdap_registrar(data)
    if created_dt is None and registrar is None:
        return None

    age_days: int | None = None
    if created_dt is not None:
        age_days = max(0, (datetime.now(timezone.utc) - created_dt).days)

    return {
        "domain_age_days": age_days,
        "registrar": registrar,
        "whois_source": "rdap",
    }


def _sync_python_whois(registered_domain: str) -> dict[str, Any] | None:
    try:
        w = whois.whois(registered_domain)
    except Exception:
        return None
    if not w:
        return None
    created_dt = _parse_iso_datetime(getattr(w, "creation_date", None))
    registrar = getattr(w, "registrar", None)
    if isinstance(registrar, list):
        registrar = registrar[0] if registrar else None
    registrar_str = str(registrar).strip() if registrar else None

    if created_dt is None and not registrar_str:
        return None

    age_days: int | None = None
    if created_dt is not None:
        age_days = max(0, (datetime.now(timezone.utc) - created_dt).days)

    return {
        "domain_age_days": age_days,
        "registrar": registrar_str,
        "whois_source": "whois",
    }


async def _query_whois(registered_domain: str, timeout_s: float = 2.5) -> dict[str, Any] | None:
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_sync_python_whois, registered_domain),
            timeout=timeout_s,
        )
    except Exception:
        return None


def score_domain_age(domain_age_days: int | None) -> tuple[int, str | None]:
    """Return (risk_delta, turkish_reason) based on domain age in days."""
    if domain_age_days is None:
        return 0, None
    if domain_age_days < 14:
        return 45, f"Çok yeni alan adı ({domain_age_days} günlük, < 14 gün)"
    if domain_age_days < 30:
        return 30, f"Yeni açılmış alan adı ({domain_age_days} günlük, < 30 gün)"
    if domain_age_days < 90:
        return 15, f"Genç alan adı ({domain_age_days} günlük, < 90 gün)"
    if domain_age_days > 365:
        return -10, f"Köklü alan adı ({domain_age_days} günlük, > 1 yıl)"
    return 0, None


class WhoisChecker:
    """Checks domain age using SQLite cache -> RDAP -> python-whois -> offline heuristic."""

    def __init__(self, storage: Storage) -> None:
        self.storage = storage

    async def lookup(
        self,
        domain: str,
        live_lookup: bool = True,
        timeout_s: float = 2.5,
    ) -> dict[str, Any]:
        ext = TLD_EXTRACTOR(domain)
        reg_domain = f"{ext.domain}.{ext.suffix}".lower() if ext.domain and ext.suffix else domain.lower()

        # 1. Check SQLite cache first (24h TTL)
        cached = self.storage.get_domain_cache(reg_domain, ttl_seconds=DOMAIN_CACHE_TTL_SECONDS)
        if cached is not None:
            return {
                "domain_age_days": cached.get("domain_age_days"),
                "registrar": cached.get("registrar"),
                "whois_source": "cache",
            }

        # 2. Live RDAP -> python-whois fallback
        if live_lookup:
            rdap_res = await _query_rdap(reg_domain, timeout_s=timeout_s)
            if rdap_res is not None:
                self.storage.set_domain_cache(reg_domain, rdap_res)
                return rdap_res

            whois_res = await _query_whois(reg_domain, timeout_s=timeout_s)
            if whois_res is not None:
                self.storage.set_domain_cache(reg_domain, whois_res)
                return whois_res

        # 3. Graceful offline heuristic fallback
        if is_official_brand_domain(domain) or is_official_brand_domain(reg_domain):
            return {
                "domain_age_days": 3650,
                "registrar": "Official Verified Domain",
                "whois_source": "offline_heuristic",
            }

        return {
            "domain_age_days": None,
            "registrar": None,
            "whois_source": "offline_heuristic",
        }
