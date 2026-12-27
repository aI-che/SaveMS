"""Layer 1: Ultra-fast (<5ms), zero-network Turkish & English Rule & URL Engine."""

from __future__ import annotations

import ipaddress
import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

import tldextract
from rapidfuzz.distance import Levenshtein

# Offline-only TLD extractor warmed once at import time (~0.015 ms per call)
TLD_EXTRACTOR = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)
TLD_EXTRACTOR("warmup.com")

# 1-to-1 length-preserving Turkish & ASCII folding map so regex offsets match
# the exact character indices in the original text (unlike str.lower() on 'İ').
_FOLD_MAP = str.maketrans(
    {
        "I": "i",
        "İ": "i",
        "ı": "i",
        "Ç": "c",
        "ç": "c",
        "Ğ": "g",
        "ğ": "g",
        "Ö": "o",
        "ö": "o",
        "Ş": "s",
        "ş": "s",
        "Ü": "u",
        "ü": "u",
        "A": "a",
        "B": "b",
        "C": "c",
        "D": "d",
        "E": "e",
        "F": "f",
        "G": "g",
        "H": "h",
        "J": "j",
        "K": "k",
        "L": "l",
        "M": "m",
        "N": "n",
        "O": "o",
        "P": "p",
        "Q": "q",
        "R": "r",
        "S": "s",
        "T": "t",
        "U": "u",
        "V": "v",
        "W": "w",
        "X": "x",
        "Y": "y",
        "Z": "z",
    }
)


def fold_turkish_exact_len(text: str) -> str:
    """Fold Turkish/English letters to lowercase ASCII while strictly preserving string length."""
    return text.translate(_FOLD_MAP)


RISKY_TLDS: frozenset[str] = frozenset(
    {
        "xyz",
        "top",
        "site",
        "tk",
        "ml",
        "ga",
        "cf",
        "gq",
        "buzz",
        "click",
        "icu",
        "online",
        "vip",
        "shop",
        "club",
        "work",
        "live",
        "info",
        "cc",
        "pw",
        "rest",
        "cfd",
        "sbs",
    }
)

URL_SHORTENERS: frozenset[str] = frozenset(
    {
        "bit.ly",
        "tinyurl.com",
        "t.co",
        "rb.gy",
        "cutt.ly",
        "shorturl.at",
        "is.gd",
        "ow.ly",
        "rebrand.ly",
        "goo.gl",
        "linktr.ee",
        "tiny.cc",
        "t.ly",
    }
)


@dataclass(frozen=True)
class BrandEntry:
    name: str
    official_domains: tuple[str, ...]
    keywords: tuple[str, ...]
    short_tokens: tuple[str, ...] = ()


BRAND_REGISTRY: tuple[BrandEntry, ...] = (
    BrandEntry("e-Devlet", ("turkiye.gov.tr",), ("edevlet", "turkiyegov", "turkiyegovtr")),
    BrandEntry("PTT", ("ptt.gov.tr", "hgs.ptt.gov.tr"), ("pttkargo", "pttodeme", "pttgonderi", "ptttakip"), ("ptt",)),
    BrandEntry("Ziraat Bankası", ("ziraatbank.com.tr",), ("ziraat", "ziraatbank", "ziraatbankasi")),
    BrandEntry("Garanti BBVA", ("garantibbva.com.tr",), ("garanti", "garantibbva", "garantibank"), ("bbva",)),
    BrandEntry("İş Bankası", ("isbank.com.tr",), ("isbank", "isbankasi", "isbanktr")),
    BrandEntry("Yapı Kredi", ("yapikredi.com.tr",), ("yapikredi", "yapikredibank")),
    BrandEntry("Akbank", ("akbank.com",), ("akbank",)),
    BrandEntry("VakıfBank", ("vakifbank.com.tr",), ("vakifbank", "vakif")),
    BrandEntry("Halkbank", ("halkbank.com.tr",), ("halkbank", "halkbankasi")),
    BrandEntry(
        "QNB Finansbank / Enpara",
        ("qnb.com.tr", "qnbfinansbank.com", "enpara.com"),
        ("finansbank", "qnbfinansbank", "enpara"),
        ("qnb",),
    ),
    BrandEntry("Papara", ("papara.com",), ("papara",)),
    BrandEntry("Turkcell", ("turkcell.com.tr",), ("turkcell",)),
    BrandEntry("Vodafone", ("vodafone.com.tr",), ("vodafone",)),
    BrandEntry("Türk Telekom", ("turktelekom.com.tr",), ("turktelekom", "telekom")),
    BrandEntry("Yurtiçi Kargo", ("yurticikargo.com",), ("yurtici", "yurticikargo")),
    BrandEntry("MNG Kargo", ("mngkargo.com.tr",), ("mngkargo",), ("mng",)),
    BrandEntry("Aras Kargo", ("araskargo.com.tr",), ("araskargo",), ("aras",)),
    BrandEntry(
        "HGS / KGM",
        ("hgs.ptt.gov.tr", "kgm.gov.tr"),
        ("hgsmusteri", "hgsodeme", "hgsgecis", "hgsborc", "otoyolgecis", "kgmgecis"),
        ("hgs", "kgm"),
    ),
    BrandEntry(
        "UYAP / GİB",
        ("uyap.gov.tr", "gib.gov.tr"),
        ("uyap", "uyapdosya", "uyapicra", "gibvergi", "vergiade", "vergiiade"),
        ("gib",),
    ),
    BrandEntry("Trendyol", ("trendyol.com",), ("trendyol",)),
    BrandEntry("Hepsiburada", ("hepsiburada.com",), ("hepsiburada",)),
    BrandEntry("Sahibinden", ("sahibinden.com",), ("sahibinden",)),
    BrandEntry("WhatsApp", ("whatsapp.com", "wa.me"), ("whatsapp",)),
    BrandEntry("Instagram", ("instagram.com",), ("instagram", "instagrarn")),
    BrandEntry("Telegram", ("telegram.org", "t.me"), ("telegram",)),
)

OFFICIAL_BRAND_DOMAINS: frozenset[str] = frozenset(
    d for b in BRAND_REGISTRY for d in b.official_domains
)

# Valid TLDs for bare-domain matching (no http/https scheme)
_BARE_TLDS = (
    "com\\.tr|gov\\.tr|org\\.tr|edu\\.tr|net\\.tr|gen\\.tr|bel\\.tr|k12\\.tr|av\\.tr|pol\\.tr|"
    "com|net|org|gov|edu|tr|xyz|top|site|tk|ml|ga|cf|gq|buzz|click|icu|online|vip|shop|club|"
    "work|live|info|cc|pw|rest|cfd|sbs|ly|gd|at|ee|me|io|co|app|pro|biz|tv|ru|de|uk|fr|us|"
    "gg|to|in|link|store|tech|cloud|page|xn--[a-z0-9-]{2,}"
)

_URL_REGEX = re.compile(
    rf"""
    (?P<full>https?://[^\s<>"{{\}}|\\^\[\]`]+)
    |
    (?P<www>(?<![@\w/])www\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:/[^\s<>"{{\}}|\\^\[\]`]*)?)
    |
    (?P<bare>(?<![@\w/.-])(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{{0,61}}[a-zA-Z0-9])?\.)+(?:{_BARE_TLDS})(?::\d{{2,5}})?(?:/[^\s<>"{{\}}|\\^\[\]`]*)?(?![a-zA-Z0-9-]))
    """,
    re.VERBOSE | re.IGNORECASE,
)

_TRAILING_PUNCT = ".,;:!?)]}>'\"…"

# ------------------------------------------------------------------
# OTP Legitimate Notice vs OTP Theft Patterns
# ------------------------------------------------------------------
_LEGIT_OTP_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bkimseyle\s+paylasmayin(?:iz)?\b"),
    re.compile(r"\bpaylasmayin(?:iz)?\b.{0,25}\b(?:sifre|kod)"),
    re.compile(r"\b(?:tek\s+kullanimlik\s+(?:sifre|kod)|onay\s+kodunuz|dogrulama\s+kodunuz|giris\s+sifreniz|islem\s+sifreniz)\b"),
    re.compile(r"\b(?:do\s+not\s+share|never\s+share|don'?t\s+share)\b"),
    re.compile(r"\b(?:your\s+(?:verification|security|login|otp)\s+code\s+is|one[- ]time\s+password)\b"),
)

_OTP_THEFT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "Yanlışlıkla kod gitti bahanesi",
        re.compile(
            r"\b(?:yanlislikla|kazara|hata(?:yla|en))\b.{0,48}\b(?:kod\w*|sifre\w*|sms|onay|pin)\b"
        ),
    ),
    (
        "Doğrulama/SMS kodu isteme",
        re.compile(
            r"\b(?:dogrulama|onay|guvenlik|sms|whatsapp|instagram|telegram|banka|giris|6\s*haneli|alti\s*haneli|4\s*haneli)\s*kod(?:u|unu|un)?\b.{0,35}\b(?:gitti|geldi|dustu|gonder(?!me)\w*|atar\w*|yolla(?!ma)\w*|paylas(?!ma)\w*|soyle(?!me)\w*|yaz(?!ma)\w*|ilet(?!me)\w*|ver(?!me)\w*)\b"
        ),
    ),
    (
        "Kod/şifre gönderme talebi",
        re.compile(
            r"\b(?:kodu|kodunu|sifreyi|sifreni|gelen\s+kodu|mesajdaki\s+kodu)\b.{0,22}\b(?:atar\s*misin\w*|gonderir\s*misin\w*|gonder(?!me)\w*|yolla(?!ma)\w*|paylas(?!ma)\w*|soyle(?!me)\w*|ilet(?!me)\w*|yaz(?!ma)\w*)\b"
        ),
    ),
    (
        "Telefonuna gelen kodu isteme",
        re.compile(
            r"\b(?:sana|numarana|telefonuna|hattina)\b.{0,35}\b(?:kod\w*|sifre\w*)\b.{0,32}\b(?:gitti|geldi|dustu|at(?!ma)\w*|gonder(?!me)\w*|yolla(?!ma)\w*|paylas(?!ma)\w*|soyle(?!me)\w*)\b"
        ),
    ),
    (
        "English OTP theft (accidental code)",
        re.compile(
            r"\b(?:accidentally|by\s+mistake|wrongly)\s+(?:sent|put|entered|used)\b.{0,45}\b(?:code|otp|pin|sms)\b"
        ),
    ),
    (
        "English OTP theft (send/forward code)",
        re.compile(
            r"\b(?:send|forward|share|give|tell|text|read)\s+(?:me\s+)?(?:the\s+|that\s+|your\s+)?(?:verification|security|login|6[- ]digit|4[- ]digit|sms|whatsapp|otp)\s*code\b"
        ),
    ),
    (
        "English OTP theft (code sent to your number)",
        re.compile(
            r"\bcode\s+(?:was\s+)?(?:sent\s+)?to\s+your\s+(?:number|phone)\b.{0,35}\b(?:send|forward|share|reply|text)\b"
        ),
    ),
)


@dataclass(frozen=True)
class PatternRule:
    code: str
    category: str  # "url" | "urgency" | "otp" | "financial" | "social_engineering" | "credential"
    severity: str  # "high" | "medium" | "low"
    weight: int
    label: str
    detail: str
    regex: re.Pattern[str]


TEXT_RULES: tuple[PatternRule, ...] = (
    # --- Legal / İcra / UYAP Fear ---
    PatternRule(
        "LEGAL_ICRA_FEAR",
        "urgency",
        "high",
        28,
        "Hukuki / icra baskısı",
        "İcra, haciz, ceza davası veya UYAP tehdidiyle panik oluşturma kalıbı.",
        re.compile(
            r"\b(?:icra\s*(?:dosya\w*|takib\w*|mudurlug\w*|islemi|emri)?|haciz\w*|ceza\s*dava\w*|uzlasma\s*(?:dosya\w*|buro\w*|sagla\w*|ucret\w*)|hakkinizda(?:ki)?\s*(?:dosya|dava|icra|sorusturma)|uyap\s*(?:dosya\w*|borc\w*|ceza\w*|sorgu\w*|bildirim\w*|uzlasma\w*)?|avukatlik\s*buro\w*|mahkeme\s*(?:celb\w*|dosya\w*|tebligat\w*|karar\w*)|yasal\s*takip|hapis\s*ceza\w*|legal\s+action|arrest\s+warrant|court\s+summons)\b"
        ),
    ),
    # --- Urgency / Countdown / Suspension ---
    PatternRule(
        "URGENCY_COUNTDOWN",
        "urgency",
        "medium",
        20,
        "Aciliyet ve süre baskısı",
        "Kullanıcıyı düşünmeden tıklamaya zorlayan aciliyet/kısıtlı süre ifadesi.",
        re.compile(
            r"\b(?:24\s*saat|12\s*saat|2\s*saat\s*icinde|hemen\s*tikla\w*|derhal\s*(?:tikla\w*|onayla\w*|guncelle\w*|ode\w*|giris)|son\s*uyari|son\s*gun\w*|son\s*odeme\s*gunu|acil\s*islem|suresi\s*dol\w*|urgent(?:ly)?|verify\s+immediately|within\s+24\s+hours|act\s+now|final\s+notice|immediate\s+action\s+required)\b"
        ),
    ),
    PatternRule(
        "ACCOUNT_SUSPENSION_THREAT",
        "urgency",
        "high",
        24,
        "Hesap askıya alma / bloke tehdidi",
        "Hesabın veya kartın kapatılacağı / askıya alınacağı tehdidi.",
        re.compile(
            r"\b(?:askiya\s*alin\w*|bloke\s*edil\w*|iptal\s*edil\w*|kapatilacak\w*|erisim\w*\s*kisitlan\w*|account\s+(?:will\s+be\s+|has\s+been\s+)?(?:suspended|locked|closed|deactivated|restricted)|temporarily\s+suspended)\b"
        ),
    ),
    # --- Cargo / Delivery / Address Trap ---
    PatternRule(
        "CARGO_DELIVERY_TRAP",
        "social_engineering",
        "medium",
        22,
        "Sahte kargo / teslimat tuzağı",
        "Eksik adres, gümrük ücreti veya teslim edilemeyen kargo bahanesi.",
        re.compile(
            r"\b(?:adres\s*(?:eksik|hatali|gecersiz|yetersiz|guncelle\w*|dogrula\w*)|teslim\s*edilemedi|gumruk\s*(?:ucret\w*|vergi\w*|bekliyor|odeme\w*)|kargo(?:nuz)?\s*(?:bekliyor|iade\s*edil\w*|teslim\s*edilemedi|dagitimda\s*kaldi|subede\s*bekliyor)|yeniden\s*teslimat|gonderiniz\s*(?:bekliyor|teslim\s*edilemedi|durduruldu)|package\s+(?:is\s+)?(?:held|delayed|undelivered|pending)|delivery\s+(?:failed|attempt\s+failed)|incomplete\s+address|customs\s+fee|reschedule\s+delivery)\b"
        ),
    ),
    # --- Financial / IBAN / HGS / Tax / Prize / Crypto ---
    PatternRule(
        "FINANCIAL_PRESSURE",
        "financial",
        "high",
        24,
        "Finansal ödeme / IBAN baskısı",
        "Acil para, IBAN gönderme, kart bloke veya borç ödeme talebi.",
        re.compile(
            r"\b(?:acil\s*para|iban\s*(?:atar\w*|gonder\w*|yolla\w*|paylas\w*)|kartiniz\s*(?:bloke|kapatil\w*|askiya|iptal)|borc\s*(?:odeme\w*|sorgula\w*|tahsilat\w*)|hgs\s*(?:borc\w*|ceza\w*|ihlal\w*|gecis\w*|odeme\w*)|otoyol\s*(?:ceza\w*|borc\w*|ihlal\w*|gecis\w*)|vergi\s*(?:iade\w*|borc\w*)|aidat\s*iade\w*|kart\s*aidat\w*|bank\s+account\s+locked|tax\s+refund|unpaid\s+(?:toll|fee|balance))\b"
        ),
    ),
    PatternRule(
        "PRIZE_CRYPTO_SCAM",
        "financial",
        "medium",
        22,
        "Sahte ödül / çekiliş / kripto vaadi",
        "Gerçek dışı çekiliş, hediye çeki veya yüksek günlük kazanç vaadi.",
        re.compile(
            r"\b(?:cekilis\w*\s*kazan\w*|hediye\s*cek\w*|ikramiye\s*kazan\w*|gunluk\s*(?:\d[\d.,]*\s*(?:tl|usd|dolar)?\s*)?(?:kazanc|gelir|kar)|kripto\s*(?:kazanc|yatirim|bonus|hediye)|bonus\s*kazan\w*|claim\s+your\s+(?:prize|reward|bonus|gift)|won\s+a\s+(?:prize|lottery|gift|iphone)|click\s+to\s+claim|guaranteed\s+(?:profit|income))\b"
        ),
    ),
    # --- Credential & Social Account Trap ---
    PatternRule(
        "CREDENTIAL_HARVEST",
        "credential",
        "high",
        24,
        "Kimlik / kart bilgisi toplama",
        "Şifre güncelleme, kimlik doğrulama veya kart bilgisi girişi talebi.",
        re.compile(
            r"\b(?:sifre\w*\s*(?:guncelle\w*|yenile\w*|dogrula\w*)|kimlik\s*(?:bilgi\w*|dogrula\w*)|kart\s*bilgi\w*|cvv\s*kod\w*|giris\s*yaparak\s*onayla\w*|verify\s+your\s+(?:identity|account|card|details)|update\s+your\s+(?:password|payment|billing))\b"
        ),
    ),
    PatternRule(
        "SOCIAL_ACCOUNT_TRAP",
        "credential",
        "high",
        24,
        "Sosyal medya hesap / telif tuzağı",
        "Telif hakkı ihlali veya mavi tik doğrulama bahanesiyle hesap ele geçirme.",
        re.compile(
            r"\b(?:telif\s*hakki\s*ihlal\w*|mavi\s*tik\s*(?:basvuru\w*|dogrula\w*|onay\w*)?|hesabiniz\s*(?:kapatilacak|silinecek|askiya\s*alinacak|dogrulanmadi)|copyright\s+infringement|blue\s+badge|verified\s+badge|community\s+guidelines\s+violation)\b"
        ),
    ),
)


def is_official_brand_domain(domain: str) -> str | None:
    """Return official brand name if domain is an exact official domain or subdomain."""
    d = (domain or "").strip().lower().rstrip(".")
    if not d:
        return None
    for brand in BRAND_REGISTRY:
        for official in brand.official_domains:
            if d == official or d.endswith("." + official):
                return brand.name
    return None


def _homoglyph_variants(raw: str) -> tuple[str, str]:
    """Generate two homoglyph-normalized forms (1->l and 1->i)."""
    base = raw.lower()
    base = base.replace("rn", "m").replace("vv", "w")
    base = (
        base.replace("0", "o")
        .replace("3", "e")
        .replace("5", "s")
        .replace("4", "a")
        .replace("7", "t")
        .replace("@", "a")
    )
    v_l = base.replace("1", "l")
    v_i = base.replace("1", "i")
    return v_l, v_i


def _detect_brand_impersonation(hostname: str, reg_domain: str, sld: str, subdomain: str) -> tuple[str, str] | None:
    """Check if an unofficial domain impersonates a known Turkish or global brand.

    Returns (brand_name, reason_detail) or None.
    """
    if is_official_brand_domain(hostname) or is_official_brand_domain(reg_domain):
        return None

    combined_raw = f"{subdomain}.{sld}" if subdomain else sld
    tokens_raw = [t for t in re.split(r"[^a-z0-9@]+", combined_raw.lower()) if t]
    joined_no_sep = re.sub(r"[^a-z0-9@]+", "", combined_raw.lower())

    joined_variants = _homoglyph_variants(joined_no_sep)
    sld_variants = _homoglyph_variants(re.sub(r"[^a-z0-9@]+", "", sld.lower()))

    token_variants: set[str] = set()
    for t in tokens_raw:
        vl, vi = _homoglyph_variants(t)
        token_variants.add(vl)
        token_variants.add(vi)

    for brand in BRAND_REGISTRY:
        # 1. Exact short token match (e.g. 'ptt' in 'ptt-kargo-odeme.site')
        for st in brand.short_tokens:
            if st in token_variants:
                return brand.name, f"Resmi olmayan alanda '{st}' marka adı geçiyor ({hostname})."

        # 2. Substring match on normalized domain/subdomain
        for kw in brand.keywords:
            for jv in joined_variants:
                if kw in jv:
                    return (
                        brand.name,
                        f"'{hostname}' alan adı {brand.name} markasını taklit ediyor (homoglif/alt-dize eşleşmesi).",
                    )

        # 3. Levenshtein similarity >= 0.78 on keywords (len >= 5)
        for kw in brand.keywords:
            if len(kw) < 5:
                continue
            candidates = list(sld_variants) + [t for t in token_variants if len(t) >= 4]
            for cand in candidates:
                # Guard length difference so short/long strings don't accidentally match
                if abs(len(cand) - len(kw)) > max(2, len(kw) // 3):
                    continue
                sim = Levenshtein.normalized_similarity(cand, kw)
                if sim >= 0.78:
                    return (
                        brand.name,
                        f"'{hostname}' alan adı {brand.name} markasına yazım benzerliği gösteriyor (benzerlik: {sim:.2f}).",
                    )

    return None


def _is_ip_literal(host: str) -> bool:
    h = host.strip("[]")
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        return False


def _extract_urls_with_spans(text: str) -> list[dict[str, Any]]:
    """Extract URLs and bare domains with exact [start, end) character offsets."""
    results: list[dict[str, Any]] = []
    for match in _URL_REGEX.finditer(text):
        raw = match.group(0)
        start, end = match.start(), match.end()

        # Strip trailing punctuation while adjusting span end accurately
        while raw and raw[-1] in _TRAILING_PUNCT:
            raw = raw[:-1]
            end -= 1
        if not raw:
            continue

        # Normalize to parseable URL
        if raw.lower().startswith(("http://", "https://")):
            normalized_url = raw
        else:
            normalized_url = f"https://{raw}"

        try:
            parsed = urlparse(normalized_url)
        except ValueError:
            continue

        host = (parsed.hostname or "").strip().lower().rstrip(".")
        if not host:
            continue

        # Validate host via offline tldextract (unless IP literal)
        is_ip = _is_ip_literal(host)
        if is_ip:
            reg_domain = host
            suffix = ""
            sld = host
            subdomain = ""
        else:
            ext = TLD_EXTRACTOR(host)
            if not ext.suffix or not ext.domain:
                continue
            reg_domain = f"{ext.domain}.{ext.suffix}"
            suffix = ext.suffix.lower()
            sld = ext.domain.lower()
            subdomain = ext.subdomain.lower()

        results.append(
            {
                "raw": raw,
                "url": normalized_url,
                "host": host,
                "registered_domain": reg_domain,
                "suffix": suffix,
                "sld": sld,
                "subdomain": subdomain,
                "is_ip": is_ip,
                "has_at_userinfo": "@" in (parsed.netloc or ""),
                "start": start,
                "end": end,
            }
        )
    return results


def _merge_spans(spans: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort spans by start offset and drop exact duplicates / subsumed lower-severity overlaps."""
    if not spans:
        return []
    sev_rank = {"high": 3, "medium": 2, "low": 1}
    ordered = sorted(
        spans,
        key=lambda s: (s["start"], -sev_rank.get(s["severity"], 0), -(s["end"] - s["start"])),
    )
    merged: list[dict[str, Any]] = []
    for sp in ordered:
        if not merged:
            merged.append(sp)
            continue
        prev = merged[-1]
        if sp["start"] < prev["end"]:
            # Overlapping span: keep the higher-severity or longer one
            if sev_rank.get(sp["severity"], 0) > sev_rank.get(prev["severity"], 0):
                merged[-1] = sp
            continue
        merged.append(sp)
    return merged


class RuleEngine:
    """Layer 1 on-device deterministic Rule & URL Engine."""

    def analyze(self, text: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        original = text or ""
        folded = fold_turkish_exact_len(original)

        signals_by_code: dict[str, dict[str, Any]] = {}
        spans: list[dict[str, Any]] = []

        def add_signal(
            code: str,
            category: str,
            severity: str,
            weight: int,
            label: str,
            detail: str,
            matched_text: str,
        ) -> None:
            existing = signals_by_code.get(code)
            if existing is None or weight > existing["weight"]:
                signals_by_code[code] = {
                    "code": code,
                    "category": category,
                    "severity": severity,
                    "weight": weight,
                    "label": label,
                    "detail": detail,
                    "matched_text": matched_text,
                }

        # --------------------------------------------------------------
        # 1. URL & Domain Analysis
        # --------------------------------------------------------------
        url_items = _extract_urls_with_spans(original)
        extracted_urls: list[str] = []
        extracted_domains: list[str] = []
        seen_urls: set[str] = set()
        seen_domains: set[str] = set()

        has_risky_url = False
        has_verified_official_domain = False
        all_domains_official = bool(url_items)

        for item in url_items:
            if item["url"] not in seen_urls:
                seen_urls.add(item["url"])
                extracted_urls.append(item["url"])
            dom = item["host"] if item["is_ip"] else item["host"]
            if dom not in seen_domains:
                seen_domains.add(dom)
                extracted_domains.append(dom)

            raw_text = original[item["start"] : item["end"]]
            official_brand = is_official_brand_domain(item["host"])
            if official_brand:
                has_verified_official_domain = True
                continue

            all_domains_official = False
            url_flagged_high = False

            # IP literal URL
            if item["is_ip"]:
                has_risky_url = True
                url_flagged_high = True
                add_signal(
                    "IP_LITERAL_URL",
                    "url",
                    "high",
                    32,
                    "IP adresli bağlantı",
                    f"Alan adı yerine doğrudan IP adresi kullanılıyor ({item['host']}).",
                    raw_text,
                )
                spans.append(
                    {
                        "start": item["start"],
                        "end": item["end"],
                        "text": raw_text,
                        "category": "url",
                        "severity": "high",
                        "label": "IP adresli bağlantı",
                    }
                )

            # @ credential obfuscation in URL
            if item["has_at_userinfo"]:
                has_risky_url = True
                url_flagged_high = True
                add_signal(
                    "URL_AT_OBFUSCATION",
                    "url",
                    "high",
                    34,
                    "URL '@' gizleme tekniği",
                    "Bağlantıda gerçek hedefi gizlemek için '@' karakteri kullanılmış.",
                    raw_text,
                )
                spans.append(
                    {
                        "start": item["start"],
                        "end": item["end"],
                        "text": raw_text,
                        "category": "url",
                        "severity": "high",
                        "label": "URL gizleme",
                    }
                )

            # Punycode or non-ASCII homoglyph domain
            if "xn--" in item["host"] or any(ord(ch) > 127 for ch in item["host"]):
                has_risky_url = True
                url_flagged_high = True
                add_signal(
                    "PUNYCODE_HOMOGLYPH",
                    "url",
                    "high",
                    34,
                    "Punycode / Homoglif alan adı",
                    f"Görsel olarak taklit edilmiş uluslararası (IDN/punycode) alan adı: {item['host']}.",
                    raw_text,
                )
                spans.append(
                    {
                        "start": item["start"],
                        "end": item["end"],
                        "text": raw_text,
                        "category": "url",
                        "severity": "high",
                        "label": "Punycode / Homoglif",
                    }
                )

            # Brand Typosquatting & Impersonation
            impersonation = _detect_brand_impersonation(
                item["host"], item["registered_domain"], item["sld"], item["subdomain"]
            )
            if impersonation:
                brand_name, detail = impersonation
                has_risky_url = True
                url_flagged_high = True
                add_signal(
                    "BRAND_TYPOSQUAT",
                    "url",
                    "high",
                    36,
                    f"Marka taklidi: {brand_name}",
                    detail,
                    raw_text,
                )
                spans.append(
                    {
                        "start": item["start"],
                        "end": item["end"],
                        "text": raw_text,
                        "category": "url",
                        "severity": "high",
                        "label": f"Marka taklidi: {brand_name}",
                    }
                )

            # URL Shortener
            if item["registered_domain"] in URL_SHORTENERS or item["host"] in URL_SHORTENERS:
                has_risky_url = True
                add_signal(
                    "URL_SHORTENER",
                    "url",
                    "medium",
                    20,
                    "Kısaltılmış bağlantı",
                    f"Nihai hedefi gizleyen kısa link servisi tespit edildi ({item['registered_domain']}).",
                    raw_text,
                )
                if not url_flagged_high:
                    spans.append(
                        {
                            "start": item["start"],
                            "end": item["end"],
                            "text": raw_text,
                            "category": "url",
                            "severity": "medium",
                            "label": "Kısaltılmış link",
                        }
                    )

            # Risky TLD
            top_tld = item["suffix"].split(".")[-1] if item["suffix"] else ""
            if top_tld in RISKY_TLDS:
                has_risky_url = True
                add_signal(
                    "RISKY_TLD",
                    "url",
                    "medium",
                    22,
                    f"Riskli uzantı (.{top_tld})",
                    f"Oltalama kampanyalarında sık kullanılan '.{top_tld}' alan adı uzantısı.",
                    raw_text,
                )
                if not url_flagged_high:
                    spans.append(
                        {
                            "start": item["start"],
                            "end": item["end"],
                            "text": raw_text,
                            "category": "url",
                            "severity": "medium",
                            "label": f"Riskli uzantı (.{top_tld})",
                        }
                    )

            # Excessive subdomains (e.g. login.turkiye.gov.tr.evil.com)
            if item["subdomain"] and len(item["subdomain"].split(".")) >= 3:
                has_risky_url = True
                add_signal(
                    "EXCESSIVE_SUBDOMAINS",
                    "url",
                    "medium",
                    16,
                    "Aşırı alt alan adı",
                    f"Güvenilir görünüm sağlamak için çok katmanlı alt alan adı kullanılmış ({item['host']}).",
                    raw_text,
                )

        # --------------------------------------------------------------
        # 2. OTP Theft vs Legitimate OTP Notice Detection
        # --------------------------------------------------------------
        is_legitimate_otp_notice = any(p.search(folded) for p in _LEGIT_OTP_PATTERNS)
        is_otp_request = False

        for desc, pat in _OTP_THEFT_PATTERNS:
            m = pat.search(folded)
            if m:
                is_otp_request = True
                matched_orig = original[m.start() : m.end()]
                add_signal(
                    "OTP_THEFT_REQUEST",
                    "otp",
                    "high",
                    62,
                    "Doğrulama kodu (OTP) ele geçirme girişimi",
                    f"Sosyal mühendislik ile doğrulama/SMS kodu isteniyor ({desc}).",
                    matched_orig,
                )
                spans.append(
                    {
                        "start": m.start(),
                        "end": m.end(),
                        "text": matched_orig,
                        "category": "otp",
                        "severity": "high",
                        "label": "OTP kodu isteme",
                    }
                )
                break

        # If both matched somehow (e.g. attacker wrote "kod geldi atar mısın"), OTP theft wins!
        if is_otp_request:
            is_legitimate_otp_notice = False

        # --------------------------------------------------------------
        # 3. Text Pattern Rules (Urgency, Fear, Legal, Cargo, Financial)
        # --------------------------------------------------------------
        if not is_legitimate_otp_notice:
            for rule in TEXT_RULES:
                for m in rule.regex.finditer(folded):
                    matched_orig = original[m.start() : m.end()]
                    add_signal(
                        rule.code,
                        rule.category,
                        rule.severity,
                        rule.weight,
                        rule.label,
                        rule.detail,
                        matched_orig,
                    )
                    spans.append(
                        {
                            "start": m.start(),
                            "end": m.end(),
                            "text": matched_orig,
                            "category": rule.category,
                            "severity": rule.severity,
                            "label": rule.label,
                        }
                    )

        # --------------------------------------------------------------
        # 4. Score Aggregation & Calibration
        # --------------------------------------------------------------
        signals = sorted(
            signals_by_code.values(),
            key=lambda s: (-s["weight"], s["code"]),
        )
        raw_score = sum(s["weight"] for s in signals)

        # Compound synergy: risky URL + social engineering / urgency text
        has_text_risk = any(s["category"] != "url" for s in signals)
        if has_risky_url and has_text_risk:
            raw_score += 12

        # OTP theft floor: even short linkless OTP theft should score strongly in Layer 1
        if is_otp_request:
            raw_score = max(raw_score, 78)

        # Legitimate automated OTP notice ("Kimseyle paylaşmayınız") without risky URLs -> SAFE
        if is_legitimate_otp_notice and not has_risky_url:
            raw_score = min(raw_score, 5)

        # Official verified domain dampening (when ALL extracted domains are official and no OTP theft)
        if all_domains_official and has_verified_official_domain and not is_otp_request:
            raw_score = int(round(raw_score * 0.25))

        score = max(0, min(100, int(round(raw_score))))
        merged_spans = _merge_spans(spans)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        return {
            "score": score,
            "latency_ms": latency_ms,
            "signals": signals,
            "extracted_urls": extracted_urls,
            "extracted_domains": extracted_domains,
            "highlighted_spans": merged_spans,
            "is_otp_request": is_otp_request,
            # Internal metadata used by DecisionEngine (stripped before API response)
            "_meta": {
                "is_legitimate_otp_notice": is_legitimate_otp_notice,
                "has_verified_official_domain": has_verified_official_domain,
                "all_domains_official": all_domains_official,
                "has_risky_url": has_risky_url,
            },
        }
