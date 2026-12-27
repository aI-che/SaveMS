"""Layer 4: Calibrated Decision Engine, Contact Trust Offset, OTP Exception & Popup Generator."""

from __future__ import annotations

from typing import Any


class DecisionEngine:
    """Fuses Layer 1 (Rule), Layer 2 (NLP), and Layer 3 (Reputation) into a final risk verdict."""

    def decide(
        self,
        rule_result: dict[str, Any],
        nlp_result: dict[str, Any],
        rep_result: dict[str, Any],
        is_known_contact: bool,
        settings: dict[str, Any],
        allowlisted: bool = False,
    ) -> dict[str, Any]:
        rule_score = int(rule_result.get("score", 0))
        nlp_score = int(nlp_result.get("score", 0))
        rep_score = int(rep_result.get("score", 0))
        rep_invoked = bool(rep_result.get("invoked", False))

        meta = rule_result.get("_meta") or {}
        is_otp_request = bool(rule_result.get("is_otp_request", False))
        is_legitimate_otp = bool(meta.get("is_legitimate_otp_notice", False))
        all_domains_official = bool(meta.get("all_domains_official", False))
        has_verified_official = bool(meta.get("has_verified_official_domain", False))
        has_risky_url = bool(meta.get("has_risky_url", False))

        domains_checked = rep_result.get("domains_checked") or []
        threat_intel_hit = any(bool(d.get("threat_intel_hit")) for d in domains_checked)

        suspicious_threshold = int(settings.get("suspicious_threshold", 40))
        high_threshold = int(settings.get("high_threshold", 70))
        contact_trust_offset = int(settings.get("contact_trust_offset", 18))
        auto_dismiss_ms = int(settings.get("auto_dismiss_ms", 7000))

        # --------------------------------------------------------------
        # 1. Calibrated Multi-Layer Score Fusion
        # --------------------------------------------------------------
        if is_otp_request:
            # Flagship scenario: linkless or linked OTP social engineering theft
            fused = max(
                int(round(0.65 * rule_score + 0.35 * nlp_score)),
                82,
            )
            if rep_invoked and rep_score > 50:
                fused = max(fused, int(round(0.55 * rule_score + 0.25 * nlp_score + 0.20 * rep_score)))
        elif is_legitimate_otp and not has_risky_url and not threat_intel_hit:
            # Legitimate automated OTP SMS ("Kimseyle paylaşmayınız") -> keep SAFE
            fused = min(int(round(0.30 * rule_score + 0.25 * nlp_score)), 16)
        elif threat_intel_hit:
            # Confirmed malicious URL/domain in OpenPhish / URLHaus
            fused = max(92, int(round(0.30 * rule_score + 0.20 * nlp_score + 0.50 * rep_score)))
        elif all_domains_official and has_verified_official and not has_risky_url:
            # Verified official brand domain (e.g., turkiye.gov.tr, ptt.gov.tr)
            base = int(round(0.35 * rule_score + 0.35 * nlp_score + 0.10 * rep_score))
            fused = min(base, 22) if rule_score <= 15 else min(base, 35)
        elif rep_invoked and domains_checked:
            weighted = 0.42 * rule_score + 0.28 * nlp_score + 0.30 * rep_score
            peak = max(rule_score, rep_score)
            if peak >= 60:
                fused = int(round(max(weighted, 0.76 * peak + 0.24 * nlp_score)))
            else:
                fused = int(round(weighted))
        else:
            # Linkless message (or live reputation disabled)
            weighted = 0.52 * rule_score + 0.48 * nlp_score
            if rule_score >= 55 or nlp_score >= 78:
                peak = max(rule_score, nlp_score)
                other = min(rule_score, nlp_score)
                fused = int(round(max(weighted, 0.74 * peak + 0.26 * other)))
            elif rule_score == 0 and nlp_score < 55:
                # Dampen borderline NLP noise on clean everyday chat with zero rule hits
                fused = int(round(0.70 * nlp_score))
            else:
                fused = int(round(weighted))

        # --------------------------------------------------------------
        # 2. Contact Trust Offset & Strict OTP Exception
        # --------------------------------------------------------------
        otp_exception_triggered = False
        contact_offset_applied = 0

        if is_known_contact:
            if is_otp_request:
                # NEVER apply contact trust discount to OTP theft requests
                otp_exception_triggered = True
                contact_offset_applied = 0
                fused = max(fused, 80)
            else:
                contact_offset_applied = contact_trust_offset
                fused = max(0, fused - contact_offset_applied)

        # --------------------------------------------------------------
        # 3. Local Allowlist Override
        # --------------------------------------------------------------
        effective_allowlisted = False
        if allowlisted and not threat_intel_hit and not is_otp_request:
            effective_allowlisted = True
            fused = min(fused, 12)

        final_score = max(0, min(100, int(round(fused))))

        # --------------------------------------------------------------
        # 4. Risk Level, Action & Summary Reasons
        # --------------------------------------------------------------
        if final_score >= high_threshold:
            risk_level = "high"
            action = "popup_high"
        elif final_score >= suspicious_threshold:
            risk_level = "suspicious"
            action = "popup_suspicious"
        else:
            risk_level = "safe"
            action = "silent"

        summary_reasons = self._build_summary_reasons(
            rule_result=rule_result,
            nlp_result=nlp_result,
            rep_result=rep_result,
            risk_level=risk_level,
            allowlisted=effective_allowlisted,
            otp_exception_triggered=otp_exception_triggered,
            is_legitimate_otp=is_legitimate_otp,
            all_domains_official=all_domains_official,
            has_verified_official=has_verified_official,
        )

        subtitle = " + ".join(summary_reasons[:2]) if summary_reasons else "Analiz tamamlandı"

        if risk_level == "high":
            popup_title = f"YÜKSEK RİSK (%{final_score})"
            popup_visible = True
        elif risk_level == "suspicious":
            popup_title = f"ŞÜPHELİ MESAJ (%{final_score})"
            popup_visible = True
        else:
            popup_title = f"GÜVENLİ (%{final_score})"
            popup_visible = False

        popup = {
            "visible": popup_visible,
            "severity": risk_level,
            "title": popup_title,
            "subtitle": subtitle,
            "auto_dismiss_ms": auto_dismiss_ms,
        }

        return {
            "final_score": final_score,
            "risk_level": risk_level,
            "action": action,
            "summary_reasons": summary_reasons,
            "allowlisted": effective_allowlisted,
            "otp_exception_triggered": otp_exception_triggered,
            "contact_offset_applied": contact_offset_applied,
            "popup": popup,
        }

    def _build_summary_reasons(
        self,
        rule_result: dict[str, Any],
        nlp_result: dict[str, Any],
        rep_result: dict[str, Any],
        risk_level: str,
        allowlisted: bool,
        otp_exception_triggered: bool,
        is_legitimate_otp: bool,
        all_domains_official: bool,
        has_verified_official: bool,
    ) -> list[str]:
        reasons: list[str] = []

        def add_unique(text: str) -> None:
            clean = (text or "").strip()
            if clean and clean not in reasons:
                reasons.append(clean)

        if allowlisted:
            add_unique("Güvenli listede (kullanıcı onayı)")
            return reasons

        if otp_exception_triggered:
            add_unique("Rehber istisnası: OTP kodu isteme")

        # Reputation highlights first (threat intel, very young domain)
        for dom in rep_result.get("domains_checked") or []:
            if dom.get("threat_intel_hit"):
                add_unique(f"Tehdit listesi eşleşmesi ({dom.get('threat_intel_source') or 'Feed'})")
            age = dom.get("domain_age_days")
            if age is not None and age < 14:
                add_unique(f"Çok yeni alan adı ({age} günlük)")
            elif age is not None and age < 30:
                add_unique(f"Yeni alan adı ({age} günlük)")

        # Top rule engine signals
        for sig in (rule_result.get("signals") or [])[:3]:
            add_unique(sig.get("label", ""))

        # NLP contribution when NLP strongly signals risk
        if int(nlp_result.get("score", 0)) >= 65 and risk_level != "safe":
            add_unique("Yüksek NLP sosyal mühendislik olasılığı")

        # Safe messaging explanations
        if risk_level == "safe" and not reasons:
            if is_legitimate_otp:
                add_unique("Standart tek kullanımlık şifre bildirimi")
            elif all_domains_official and has_verified_official:
                add_unique("Doğrulanmış resmi alan adı")
            else:
                add_unique("Riskli kalıp veya bağlantı tespit edilmedi")

        return reasons[:5]
