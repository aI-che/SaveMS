"""Comprehensive unit and integration tests for SaveMS backend."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Ensure the backend directory is importable as `app.*`
BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.engine.rule_engine import RuleEngine
from app.main import create_app
from app.reputation.threat_intel import ThreatIntelIndex
from app.reputation.url_resolver import is_blocked_ip, validate_url_ssrf


@pytest.fixture()
def isolated_client(tmp_path: Path):
    """Create a FastAPI TestClient backed by an isolated temp SQLite DB & threat feed."""
    db_file = tmp_path / "test_savems.db"
    threat_file = tmp_path / "threat_domains.json"
    threat_file.write_text(
        json.dumps(
            {
                "entries": [
                    {
                        "domain": "evil-phish-bank.xyz",
                        "url": "https://evil-phish-bank.xyz/login",
                        "source": "OpenPhish",
                    },
                    {
                        "domain": "ptt-odeme-sahte.site",
                        "source": "URLHaus",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    app = create_app(
        db_path=db_file,
        threat_domains_path=threat_file,
    )
    with TestClient(app) as client:
        yield client


# ======================================================================
# 1. Layer 1 Rule Engine: Speed, Spans, Typosquatting & Official Domains
# ======================================================================
def test_rule_engine_latency_under_5ms():
    engine = RuleEngine()
    messages = [
        "PTT Kargonuz adres eksik nedeniyle teslim edilemedi. 24 saat içinde https://ptt-kargo-odeme.site/takip adresinden güncelleyin.",
        "Hakkınızda UYAP icra dosyası açılmıştır, son gün bugün: e-dev1et.xyz/dosya",
        "Yanlışlıkla sana 6 haneli doğrulama kodu gitti, atar mısın?",
        "Akşam saat 8'de buluşalım mı? Görüşürüz.",
        "Tek kullanımlık şifreniz 482910. Kimseyle paylaşmayınız.",
        "URGENT: Your package delivery failed due to customs fee. Verify immediately at bit.ly/3xYz99",
    ]
    for msg in messages:
        res = engine.analyze(msg)
        assert res["latency_ms"] < 5.0, f"Expected <5ms, got {res['latency_ms']}ms for: {msg}"


def test_rule_engine_exact_turkish_character_spans():
    engine = RuleEngine()
    # Includes uppercase Turkish İ, I, Ş, Ğ, Ö, Ü, Ç which break naive str.lower() offsets!
    text = "İCRA DOSYANIZ AÇILDI! 24 SAAT içinde PTT-KARGO-ODEME.SITE adresinden ödeme yapın."
    res = engine.analyze(text)
    assert len(res["highlighted_spans"]) >= 2
    for sp in res["highlighted_spans"]:
        assert 0 <= sp["start"] < sp["end"] <= len(text)
        assert text[sp["start"] : sp["end"]] == sp["text"], (
            f"Span mismatch: expected {text[sp['start']:sp['end']]!r}, got {sp['text']!r}"
        )


def test_brand_typosquatting_vs_official_domains():
    engine = RuleEngine()

    # Typosquatted e-Devlet with homoglyph 1->l and risky TLD
    r_edevlet_fake = engine.analyze("Hakkınızda dosya var, hemen giriş yapın: https://e-dev1et.xyz/giris")
    codes_fake_1 = {s["code"] for s in r_edevlet_fake["signals"]}
    assert "BRAND_TYPOSQUAT" in codes_fake_1
    assert "RISKY_TLD" in codes_fake_1
    assert r_edevlet_fake["score"] >= 60

    # Impersonated PTT kargo domain with risky TLD
    r_ptt_fake = engine.analyze("Kargonuz bekliyor, adres eksik: ptt-kargo-odeme.site/odeme")
    codes_fake_2 = {s["code"] for s in r_ptt_fake["signals"]}
    assert "BRAND_TYPOSQUAT" in codes_fake_2
    assert "RISKY_TLD" in codes_fake_2
    assert "ptt-kargo-odeme.site" in r_ptt_fake["extracted_domains"]
    assert r_ptt_fake["score"] >= 65

    # Official PTT & e-Devlet domains should NOT trigger BRAND_TYPOSQUAT and should score low
    r_ptt_official = engine.analyze("Kargo takip bilginiz için https://ptt.gov.tr/takip adresini ziyaret edebilirsiniz.")
    codes_off_1 = {s["code"] for s in r_ptt_official["signals"]}
    assert "BRAND_TYPOSQUAT" not in codes_off_1
    assert "RISKY_TLD" not in codes_off_1
    assert r_ptt_official["score"] <= 15

    r_edevlet_official = engine.analyze("Belgeniz hazırlandı, https://www.turkiye.gov.tr üzerinden görüntüleyebilirsiniz.")
    codes_off_2 = {s["code"] for s in r_edevlet_official["signals"]}
    assert "BRAND_TYPOSQUAT" not in codes_off_2
    assert r_edevlet_official["score"] <= 15


def test_punycode_shortener_and_ip_url_detection():
    engine = RuleEngine()

    r_puny = engine.analyze("Hesabınız askıya alınacak: https://xn--edevlet-9wa.xyz/onay")
    assert "PUNYCODE_HOMOGLYPH" in {s["code"] for s in r_puny["signals"]}

    r_short = engine.analyze("Ödül kazandınız hemen tıklayın: bit.ly/3xYzAb")
    assert "URL_SHORTENER" in {s["code"] for s in r_short["signals"]}
    assert "bit.ly" in r_short["extracted_domains"]

    r_ip = engine.analyze("Kartınız bloke edildi, giriş yapın: http://185.44.12.9/bank")
    assert "IP_LITERAL_URL" in {s["code"] for s in r_ip["signals"]}


# ======================================================================
# 2. Contact Trust Offset vs Strict OTP Exception & Legitimate OTP Safety
# ======================================================================
def test_known_contact_offset_applied_to_non_otp_but_bypassed_for_otp_theft(isolated_client: TestClient):
    # A. Non-OTP suspicious message: known contact receives trust offset (18 pts)
    non_otp_text = "Kargonuz teslim edilemedi, adres eksik olduğu için 24 saat içinde güncelleyin."
    resp_unknown = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "sms",
            "sender": "DEMO-SENDER",
            "text": non_otp_text,
            "is_known_contact": False,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert resp_unknown.status_code == 200
    d_unknown = resp_unknown.json()
    assert d_unknown["contact_offset_applied"] == 0
    assert d_unknown["otp_exception_triggered"] is False

    resp_known = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "whatsapp",
            "sender": "Ahmet Yılmaz",
            "text": non_otp_text,
            "is_known_contact": True,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert resp_known.status_code == 200
    d_known = resp_known.json()
    assert d_known["contact_offset_applied"] == 18
    assert d_known["otp_exception_triggered"] is False
    assert d_known["final_score"] < d_unknown["final_score"]

    # B. Linkless Turkish OTP theft from a KNOWN contact:
    # MUST bypass contact offset, set otp_exception_triggered=True, and score HIGH RISK (>=75)!
    resp_otp = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "whatsapp",
            "sender": "Kardeşim",
            "text": "Yanlışlıkla sana 6 haneli doğrulama kodu gitti, atar mısın?",
            "is_known_contact": True,
            "enable_live_reputation": True,
            "save_to_history": False,
        },
    )
    assert resp_otp.status_code == 200
    d_otp = resp_otp.json()
    assert d_otp["layers"]["rule_engine"]["is_otp_request"] is True
    assert d_otp["otp_exception_triggered"] is True
    assert d_otp["contact_offset_applied"] == 0
    assert d_otp["final_score"] >= 75
    assert d_otp["risk_level"] == "high"
    assert d_otp["action"] == "popup_high"
    assert d_otp["popup"]["visible"] is True


def test_legitimate_bank_otp_message_is_safe(isolated_client: TestClient):
    resp = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "sms",
            "sender": "ZIRAATBANK",
            "text": "Tek kullanımlık şifreniz 482910. Güvenliğiniz için kimseyle paylaşmayınız.",
            "is_known_contact": False,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["layers"]["rule_engine"]["is_otp_request"] is False
    assert data["otp_exception_triggered"] is False
    assert data["risk_level"] == "safe"
    assert data["action"] == "silent"
    assert data["final_score"] < 30
    assert data["popup"]["visible"] is False


# ======================================================================
# 3. Privacy-By-Architecture & SSRF Protection Tests
# ======================================================================
def test_privacy_contract_reputation_endpoint_rejects_text_and_sender(isolated_client: TestClient):
    # Attempting to pass `text` or `sender` MUST be rejected with HTTP 422 (extra="forbid")
    for forbidden_payload in (
        {"domains": ["ptt-odeme.xyz"], "urls": [], "text": "gizli mesaj"},
        {"domains": ["ptt-odeme.xyz"], "urls": [], "sender": "DEMO-SENDER"},
        {"domains": ["ptt-odeme.xyz"], "urls": [], "message": "gizli içerik"},
        {"domains": ["ptt-odeme.xyz"], "text": "a", "sender": "b"},
    ):
        resp = isolated_client.post("/api/reputation/domain", json=forbidden_payload)
        assert resp.status_code == 422, f"Expected 422 for payload {forbidden_payload}, got {resp.status_code}"

    # Valid domain-only request succeeds and hits our test threat feed
    resp_ok = isolated_client.post(
        "/api/reputation/domain",
        json={
            "domains": ["evil-phish-bank.xyz"],
            "urls": ["https://evil-phish-bank.xyz/login"],
            "live_lookup": False,
        },
    )
    assert resp_ok.status_code == 200
    body = resp_ok.json()
    assert body["invoked"] is True
    assert body["privacy_enforced"] is True
    assert body["domains_checked"][0]["threat_intel_hit"] is True
    assert body["domains_checked"][0]["threat_intel_source"] == "OpenPhish"
    assert body["score"] >= 90


def test_privacy_audit_zero_outbound_bytes_for_linkless_message(isolated_client: TestClient):
    resp = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "whatsapp",
            "sender": "DEMO-SENDER",
            "text": "Yanlışlıkla sana 6 haneli doğrulama kodu gitti, atar mısın?",
            "is_known_contact": False,
            "enable_live_reputation": True,
            "save_to_history": False,
        },
    )
    assert resp.status_code == 200
    audit = resp.json()["privacy_audit"]
    assert audit["message_text_transmitted"] is False
    assert audit["sender_transmitted"] is False
    assert audit["outbound_bytes"] == 0
    assert audit["outbound_endpoint"] is None
    assert audit["outbound_payload"] is None
    assert resp.json()["layers"]["reputation"]["invoked"] is False


def test_ssrf_protection_blocks_private_loopback_and_metadata_ips():
    for ip in (
        "127.0.0.1",
        "10.0.0.5",
        "172.16.0.1",
        "192.168.1.10",
        "169.254.169.254",
        "100.64.0.1",
        "::1",
        "::ffff:127.0.0.1",
        "fc00::1",
        "0.0.0.0",
    ):
        assert is_blocked_ip(ip) is True, f"Expected {ip} to be blocked"

    assert is_blocked_ip("1.1.1.1") is False
    assert is_blocked_ip("8.8.8.8") is False

    async def _check_urls():
        for bad_url in (
            "http://127.0.0.1:8000/api/health",
            "http://localhost/admin",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
            "file:///etc/passwd",
            "gopher://127.0.0.1:6379/",
        ):
            allowed, reason, _ = await validate_url_ssrf(bad_url)
            assert allowed is False, f"Expected {bad_url} to be blocked, got allowed=True"
            assert reason is not None

    asyncio.run(_check_urls())


def test_official_domain_and_english_otp_end_to_end(isolated_client: TestClient):
    # Official verified domain with normal notification text -> safe (<25)
    r_off = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "sms",
            "sender": "TURKIYEGOV",
            "text": "Belgeniz oluşturuldu, https://www.turkiye.gov.tr adresinden görüntüleyebilirsiniz.",
            "is_known_contact": False,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert r_off.status_code == 200
    d_off = r_off.json()
    assert d_off["final_score"] < 25
    assert d_off["risk_level"] == "safe"

    # English linkless OTP theft from known contact -> HIGH RISK + otp_exception_triggered
    r_en_otp = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "whatsapp",
            "sender": "Alex",
            "text": "Hey I accidentally sent a 6-digit verification code to your phone, can you forward me the verification code?",
            "is_known_contact": True,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert r_en_otp.status_code == 200
    d_en_otp = r_en_otp.json()
    assert d_en_otp["layers"]["rule_engine"]["is_otp_request"] is True
    assert d_en_otp["otp_exception_triggered"] is True
    assert d_en_otp["contact_offset_applied"] == 0
    assert d_en_otp["final_score"] >= 75
    assert d_en_otp["risk_level"] == "high"


def test_whois_sqlite_cache_hit(isolated_client: TestClient):
    storage = isolated_client.app.state.storage
    storage.set_domain_cache(
        "fresh-scam.xyz",
        {"domain_age_days": 4, "registrar": "CheapRegistrar Inc.", "whois_source": "rdap"},
    )
    resp = isolated_client.post(
        "/api/reputation/domain",
        json={"domains": ["fresh-scam.xyz"], "urls": [], "live_lookup": False},
    )
    assert resp.status_code == 200
    dom = resp.json()["domains_checked"][0]
    assert dom["whois_source"] == "cache"
    assert dom["domain_age_days"] == 4
    assert dom["registrar"] == "CheapRegistrar Inc."
    assert dom["risk_score"] >= 65


# ======================================================================
# 4. Feedback Loop, Allowlist, History, Settings & Health Endpoints
# ======================================================================
def test_feedback_safe_allowlist_lowers_subsequent_score(isolated_client: TestClient):
    sender = "DEMO-SENDER"
    msg = "Kargonuz şubede bekliyor, adres eksik bilgisini 24 saat içinde güncelleyin."

    # Initial scan (high/suspicious)
    r1 = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "sms",
            "sender": sender,
            "text": msg,
            "is_known_contact": False,
            "enable_live_reputation": False,
            "save_to_history": True,
        },
    )
    assert r1.status_code == 200
    d1 = r1.json()
    scan_id = d1["scan_id"]
    assert scan_id is not None
    assert d1["final_score"] >= 40
    assert d1["allowlisted"] is False

    # Mark safe via feedback endpoint
    fb = isolated_client.post(
        "/api/feedback/safe",
        json={"scan_id": scan_id, "sender": sender, "note": "Tanıdık kargo görevlisi"},
    )
    assert fb.status_code == 200
    fb_data = fb.json()
    assert fb_data["status"] == "ok"
    assert fb_data["allowlist_entry"]["entry_type"] == "sender"
    assert fb_data["allowlist_entry"]["value"] == sender
    entry_id = fb_data["allowlist_entry"]["id"]

    # Verify allowlist listing
    al = isolated_client.get("/api/allowlist").json()
    assert al["total"] == 1
    assert al["items"][0]["id"] == entry_id

    # Verify history detail reflects updated safe state
    hist_detail = isolated_client.get(f"/api/history/{scan_id}").json()
    assert hist_detail["allowlisted"] is True
    assert hist_detail["risk_level"] == "safe"

    # Re-scan same sender & message: MUST be allowlisted with much lower score & safe!
    r2 = isolated_client.post(
        "/api/analyze/full",
        json={
            "channel": "sms",
            "sender": sender,
            "text": msg,
            "is_known_contact": False,
            "enable_live_reputation": False,
            "save_to_history": False,
        },
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["allowlisted"] is True
    assert d2["risk_level"] == "safe"
    assert d2["action"] == "silent"
    assert d2["final_score"] < d1["final_score"]
    assert d2["final_score"] <= 15

    # Delete allowlist entry
    del_resp = isolated_client.delete(f"/api/allowlist/{entry_id}")
    assert del_resp.status_code == 200
    assert isolated_client.get("/api/allowlist").json()["total"] == 0


def test_health_settings_history_and_metadata_endpoints(isolated_client: TestClient):
    # Health
    h = isolated_client.get("/api/health")
    assert h.status_code == 200
    hd = h.json()
    assert hd["status"] == "ok"
    assert hd["db_ready"] is True
    assert hd["threat_domains_loaded"] == 2

    # Settings defaults & update
    s_def = isolated_client.get("/api/settings").json()
    assert s_def == {
        "suspicious_threshold": 40,
        "high_threshold": 70,
        "contact_trust_offset": 18,
        "enable_live_reputation": True,
        "auto_dismiss_ms": 7000,
    }

    s_upd = isolated_client.put(
        "/api/settings",
        json={"suspicious_threshold": 45, "high_threshold": 75, "contact_trust_offset": 20},
    )
    assert s_upd.status_code == 200
    assert s_upd.json()["suspicious_threshold"] == 45
    assert s_upd.json()["contact_trust_offset"] == 20

    # Invalid settings (suspicious >= high) rejected
    s_bad = isolated_client.put(
        "/api/settings",
        json={"suspicious_threshold": 80, "high_threshold": 70},
    )
    assert s_bad.status_code == 422

    # History list & 404 on missing scan
    hist = isolated_client.get("/api/history")
    assert hist.status_code == 200
    assert "items" in hist.json()
    assert isolated_client.get("/api/history/999999").status_code == 404

    # Datasets manifest, samples & model metrics endpoints
    assert isolated_client.get("/api/datasets/manifest").status_code == 200
    assert isolated_client.get("/api/datasets/samples").status_code == 200
    assert isolated_client.get("/api/model/metrics").status_code == 200


def test_threat_intel_index_matching(tmp_path: Path):
    feed = tmp_path / "threats.json"
    feed.write_text(json.dumps({"domains": ["bad-domain.xyz"], "urls": ["https://sub.evil.top/pay"]}))
    idx = ThreatIntelIndex(feed_path=feed)
    assert idx.count == 2
    assert idx.check("www.bad-domain.xyz") == (True, "URLHaus / OpenPhish")
    assert idx.check("sub.bad-domain.xyz") == (True, "URLHaus / OpenPhish")
    assert idx.check("sub.evil.top", "https://sub.evil.top/pay") == (True, "URLHaus / OpenPhish")
    assert idx.check("turkiye.gov.tr") == (False, None)
