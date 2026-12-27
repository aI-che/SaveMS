"""Turkish-aware text normalization and structural feature enrichment.

This module implements consistent, reproducible preprocessing shared across
training, evaluation, model export, and backend inference:
1. Turkish-aware Unicode normalization (``İ`` -> ``i``, ``I`` -> ``ı``, NFC).
2. Preservation of raw semantic text alongside explicit structural indicator
   tokens (``__URL__``, ``__SHORT_URL__``, ``__PHONE__``, ``__OTP_CODE__``,
   ``__CURRENCY__``, ``__IBAN__``) so TF-IDF captures both linguistic context
   and structural smishing signals.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Dict, List

# Common URL shorteners heavily abused in smishing campaigns
SHORTENER_DOMAINS = (
    "bit.ly",
    "tinyurl.com",
    "t.co",
    "goo.gl",
    "is.gd",
    "rb.gy",
    "cutt.ly",
    "shorturl.at",
    "ow.ly",
    "buff.ly",
    "bit.do",
    "tiny.cc",
    "s.id",
    "rebrand.ly",
    "tr.im",
    "kisa.link",
    "kisalt.com",
    "lnk.to",
    "v.gd",
    "u.to",
    "clck.ru",
    "urlzs.com",
    "youtu.be",
)

URL_REGEX = re.compile(
    r"(?i)(?:https?://|www\.)[^\s<>\"'()]+|"
    r"\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"(?:com|net|org|gov|edu|tr|xyz|top|site|online|info|shop|click|club|"
    r"vip|icu|live|pro|app|dev|io|co|me|ly|cc|ru|tk|ml|ga|cf|gq|link|store|"
    r"tech|pw|buzz|work|support|help|page|pages\.dev|vercel\.app|blogspot\.com)"
    r"(?:/[^\s<>\"'()]*)?"
)

PHONE_REGEX = re.compile(
    r"(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\w)"
    r"|(?<!\w)(?:0?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2})(?!\w)"
    r"|(?<!\w)(?:0850|444)[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\w)"
)

# 4 to 8 digit standalone numeric codes (OTP, PIN, verification codes)
OTP_CODE_REGEX = re.compile(r"(?<!\d)\d{4,8}(?!\d)")

CURRENCY_REGEX = re.compile(
    r"(?i)(?:(?:\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d{1,2})?)\s*(?:tl|try|₺|\$|€|£|usd|eur|gbp|lira|kuruş|kurus))"
    r"|(?:(?:₺|\$|€|£)\s*\d+(?:[.,]\d{1,2})?)"
)

IBAN_REGEX = re.compile(r"(?i)\bTR\s?\d{2}(?:\s?\d{4}){5}\s?\d{2}\b")

WHITESPACE_REGEX = re.compile(r"\s+")

# Word tokenizer pattern matching both structural tokens (__URL__) and Unicode words
WORD_TOKEN_PATTERN = r"(?u)(?:__[A-Z_]+__|\b[^\W\d_][\w']*\b|\b\d{4,6}\b)"

# Structural indicator tokens preserved verbatim in preprocessed text
STRUCTURAL_TOKENS = (
    "__URL__",
    "__SHORT_URL__",
    "__PHONE__",
    "__OTP_CODE__",
    "__CURRENCY__",
    "__IBAN__",
)


def turkish_lower(text: str) -> str:
    """Lowercase text with Turkish-specific I/İ casing rules."""
    if not text:
        return ""
    text = unicodedata.normalize("NFC", str(text))
    # Handle Turkish dotted/dotless I before standard lowercasing
    text = text.replace("İ", "i").replace("I\u0307", "i").replace("I", "ı")
    return text.lower()


def extract_structural_tokens(text: str) -> List[str]:
    """Detect structural smishing indicators present in a raw message."""
    if not text:
        return []

    tokens: List[str] = []
    raw_lower = text.lower()

    urls = URL_REGEX.findall(text)
    if urls:
        tokens.append("__URL__")
        if any(
            any(shortener in u.lower() for shortener in SHORTENER_DOMAINS)
            for u in urls
        ):
            tokens.append("__SHORT_URL__")

    if IBAN_REGEX.search(text):
        tokens.append("__IBAN__")

    # Mask IBAN and URLs before checking phone and OTP numbers to reduce overlap
    masked = URL_REGEX.sub(" ", text)
    masked = IBAN_REGEX.sub(" ", masked)

    if PHONE_REGEX.search(masked):
        tokens.append("__PHONE__")
        masked = PHONE_REGEX.sub(" ", masked)

    if CURRENCY_REGEX.search(text):
        tokens.append("__CURRENCY__")

    # Check OTP code only after phone/IBAN/URL removal
    if OTP_CODE_REGEX.search(masked):
        # Avoid flagging obvious years like 2024/2025/2026 unless OTP context exists
        codes = OTP_CODE_REGEX.findall(masked)
        non_year_codes = [c for c in codes if not (len(c) == 4 and 1990 <= int(c) <= 2035)]
        otp_hints = ("kod", "şifre", "sifre", "otp", "pin", "code", "doğrulama", "dogrulama", "onay")
        if non_year_codes or any(h in raw_lower for h in otp_hints):
            tokens.append("__OTP_CODE__")

    return tokens


def preprocess_text(text: str) -> str:
    """Normalize text using Turkish Unicode rules and append structural tokens.

    Preserves the normalized raw text so semantic tokens and domain substrings
    remain intact for word + char_wb TF-IDF, while appending structural indicator
    tokens (``__URL__``, ``__SHORT_URL__``, ``__PHONE__``, ``__OTP_CODE__``,
    ``__CURRENCY__``, ``__IBAN__``).
    """
    if text is None:
        return ""

    raw = str(text).strip()
    if not raw:
        return ""

    structural = extract_structural_tokens(raw)
    normalized = turkish_lower(raw)
    # Remove invisible zero-width characters often used to evade spam filters
    normalized = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", normalized)
    normalized = WHITESPACE_REGEX.sub(" ", normalized).strip()

    if structural:
        return f"{normalized} {' '.join(structural)}"
    return normalized


def deduplication_key(text: str) -> str:
    """Return a canonical key for exact/near-exact cross-source deduplication."""
    norm = turkish_lower(str(text or ""))
    norm = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", norm)
    norm = WHITESPACE_REGEX.sub(" ", norm).strip()
    return norm


def get_preprocessing_spec() -> Dict[str, object]:
    """Return serializable metadata describing preprocessing behavior."""
    return {
        "turkish_lower": True,
        "unicode_nfc": True,
        "strip_zero_width": True,
        "structural_tokens": list(STRUCTURAL_TOKENS),
        "shortener_domains": list(SHORTENER_DOMAINS),
        "word_token_pattern": WORD_TOKEN_PATTERN,
    }
