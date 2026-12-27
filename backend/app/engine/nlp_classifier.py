"""Layer 2: On-device Turkish & English NLP Classifier (TF-IDF + Calibrated LR).

Supports:
1. Loading trained ``tfidf_calibrated_model.joblib`` from ml-pipeline/artifacts.
2. Fallback to ``compact_tfidf_model.json`` if joblib artifact is absent.
3. Built-in calibrated Turkish/English lexical logistic fallback during parallel dev.
4. Automatic mtime-based hot reload whenever trained artifacts appear or update.
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import re
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any

import joblib
import numpy as np

from app.config import COMPACT_MODEL_PATH, JOBLIB_MODEL_PATH, ML_PIPELINE_DIR


# ----------------------------------------------------------------------
# Shared Turkish-aware preprocessing (exact parity with ml-pipeline/preprocess.py)
# ----------------------------------------------------------------------
def _load_shared_preprocess():
    preprocess_path = ML_PIPELINE_DIR / "preprocess.py"
    if preprocess_path.exists():
        try:
            spec = importlib.util.spec_from_file_location("savems_ml_preprocess", str(preprocess_path))
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                if hasattr(mod, "preprocess_text"):
                    return mod.preprocess_text
        except Exception:
            pass
    return None


_SHORTENER_DOMAINS = (
    "bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "rb.gy", "cutt.ly",
    "shorturl.at", "ow.ly", "buff.ly", "bit.do", "tiny.cc", "s.id", "rebrand.ly",
    "kisa.link", "kisalt.com", "lnk.to", "v.gd", "u.to", "clck.ru", "t.ly",
)
_URL_RE = re.compile(
    r"(?i)(?:https?://|www\.)[^\s<>\"'()]+|"
    r"\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"(?:com|net|org|gov|edu|tr|xyz|top|site|online|info|shop|click|club|"
    r"vip|icu|live|pro|app|dev|io|co|me|ly|cc|ru|tk|ml|ga|cf|gq|link|store|"
    r"tech|pw|buzz|work|support|help|page)(?:/[^\s<>\"'()]*)?"
)
_PHONE_RE = re.compile(
    r"(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\w)"
    r"|(?<!\w)(?:0?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2})(?!\w)"
    r"|(?<!\w)(?:0850|444)[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\w)"
)
_OTP_RE = re.compile(r"(?<!\d)\d{4,8}(?!\d)")
_CURRENCY_RE = re.compile(
    r"(?i)(?:(?:\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d{1,2})?)\s*(?:tl|try|₺|\$|€|£|usd|eur|gbp|lira|kuruş|kurus))"
    r"|(?:(?:₺|\$|€|£)\s*\d+(?:[.,]\d{1,2})?)"
)
_IBAN_RE = re.compile(r"(?i)\bTR\s?\d{2}(?:\s?\d{4}){5}\s?\d{2}\b")
_WS_RE = re.compile(r"\s+")
_WORD_RE = re.compile(r"(?u)(?:__[A-Z_]+__|\b[^\W\d_][\w']*\b|\b\d{4,6}\b)")


def _fallback_preprocess_text(text: str) -> str:
    if text is None:
        return ""
    raw = str(text).strip()
    if not raw:
        return ""
    raw_lower = raw.lower()
    tokens: list[str] = []
    urls = _URL_RE.findall(raw)
    if urls:
        tokens.append("__URL__")
        if any(any(s in u.lower() for s in _SHORTENER_DOMAINS) for u in urls):
            tokens.append("__SHORT_URL__")
    if _IBAN_RE.search(raw):
        tokens.append("__IBAN__")
    masked = _IBAN_RE.sub(" ", _URL_RE.sub(" ", raw))
    if _PHONE_RE.search(masked):
        tokens.append("__PHONE__")
        masked = _PHONE_RE.sub(" ", masked)
    if _CURRENCY_RE.search(raw):
        tokens.append("__CURRENCY__")
    if _OTP_RE.search(masked):
        codes = _OTP_RE.findall(masked)
        non_year = [c for c in codes if not (len(c) == 4 and 1990 <= int(c) <= 2035)]
        otp_hints = ("kod", "şifre", "sifre", "otp", "pin", "code", "doğrulama", "dogrulama", "onay")
        if non_year or any(h in raw_lower for h in otp_hints):
            tokens.append("__OTP_CODE__")

    norm = unicodedata.normalize("NFC", raw)
    norm = norm.replace("İ", "i").replace("I\u0307", "i").replace("I", "ı").lower()
    norm = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", norm)
    norm = _WS_RE.sub(" ", norm).strip()
    return f"{norm} {' '.join(tokens)}" if tokens else norm


_SHARED_PREPROCESS = _load_shared_preprocess()


def preprocess_for_nlp(text: str) -> str:
    if _SHARED_PREPROCESS is not None:
        return _SHARED_PREPROCESS(text)
    return _fallback_preprocess_text(text)


# ----------------------------------------------------------------------
# Built-in fallback calibrated lexicon (used only if trained artifacts absent)
# ----------------------------------------------------------------------
_FALLBACK_WEIGHTS: dict[str, float] = {
    # High-signal Turkish smishing terms
    "tıklayın": 1.65,
    "tiklayin": 1.65,
    "tıklayınız": 1.55,
    "hemen": 0.95,
    "acilen": 1.15,
    "acil": 1.05,
    "yanlışlıkla": 1.85,
    "yanlislikla": 1.85,
    "doğrulama": 1.15,
    "dogrulama": 1.15,
    "kodu": 1.25,
    "kodunu": 1.45,
    "atar": 1.35,
    "atarmısın": 1.45,
    "gönderir": 1.15,
    "icra": 1.95,
    "haciz": 1.95,
    "uzlaşma": 1.85,
    "uzlasma": 1.85,
    "uyap": 1.75,
    "ceza": 1.35,
    "dosyanız": 1.65,
    "dosyaniz": 1.65,
    "hakkınızda": 1.45,
    "askıya": 1.75,
    "askiya": 1.75,
    "bloke": 1.70,
    "kapatılacak": 1.65,
    "iptal": 0.95,
    "adres": 1.05,
    "eksik": 1.45,
    "teslim": 0.95,
    "edilemedi": 1.55,
    "gümrük": 1.65,
    "gumruk": 1.65,
    "kargonuz": 1.35,
    "kargo": 0.85,
    "ptt": 1.10,
    "hgs": 1.45,
    "borç": 1.25,
    "borc": 1.25,
    "ödeme": 1.15,
    "odeme": 1.15,
    "vergi": 1.10,
    "iadesi": 1.40,
    "çekiliş": 1.85,
    "cekilis": 1.85,
    "kazandınız": 1.95,
    "kazandiniz": 1.95,
    "hediye": 1.25,
    "çeki": 1.25,
    "kripto": 1.45,
    "kazanç": 1.55,
    "iban": 1.35,
    "telif": 1.75,
    "ihlali": 1.55,
    "mavi": 0.85,
    "tik": 1.10,
    "güncelle": 1.25,
    "güncelleyin": 1.45,
    "onaylayın": 1.35,
    "linke": 1.55,
    "bağlantı": 1.05,
    "saat": 0.65,
    "son": 0.55,
    "uyarı": 1.30,
    "edevlet": 1.45,
    "devlet": 0.95,
    # High-signal English smishing terms
    "urgent": 1.65,
    "suspended": 1.85,
    "verify": 1.45,
    "immediately": 1.45,
    "click": 1.35,
    "claim": 1.55,
    "prize": 1.75,
    "winner": 1.65,
    "won": 1.35,
    "locked": 1.45,
    "customs": 1.50,
    "delivery": 0.95,
    "package": 0.95,
    "failed": 1.25,
    "accidentally": 1.65,
    "verification": 1.20,
    "code": 0.90,
    "forward": 1.20,
    "refund": 1.30,
    "cryptocurrency": 1.45,
    # Structural tokens
    "__URL__": 0.85,
    "__SHORT_URL__": 1.55,
    "__IBAN__": 0.95,
    "__CURRENCY__": 0.55,
    # Bigrams
    "yanlışlıkla sana": 1.80,
    "doğrulama kodu": 1.35,
    "atar mısın": 1.65,
    "adres eksik": 1.75,
    "teslim edilemedi": 1.75,
    "askıya alınacak": 1.85,
    "24 saat": 1.45,
    "hemen tıklayın": 1.85,
    "icra dosyası": 1.90,
    "ceza davası": 1.85,
    "telif hakkı": 1.80,
    "kimseyle paylaşmayınız": -3.40,
    "kimseyle paylaşmayın": -3.40,
    "tek kullanımlık": -2.10,
    "do not": -1.40,
    "never share": -2.60,
    # Safe / everyday Turkish & English ham tokens
    "kimseyle": -2.20,
    "paylaşmayınız": -2.60,
    "paylaşmayın": -2.40,
    "paylasmayiniz": -2.60,
    "tamam": -1.35,
    "görüşürüz": -1.45,
    "gorusuruz": -1.45,
    "merhaba": -0.75,
    "selam": -0.75,
    "akşam": -1.05,
    "aksam": -1.05,
    "teşekkürler": -1.25,
    "tesekkurler": -1.25,
    "teşekkür": -1.10,
    "toplantı": -1.15,
    "toplanti": -1.15,
    "neredesin": -1.35,
    "geliyorum": -1.35,
    "günaydın": -1.35,
    "gunaydin": -1.35,
    "iyi": -0.70,
    "günler": -0.75,
    "anne": -1.05,
    "baba": -1.05,
    "canım": -1.15,
    "müsait": -1.15,
    "kahve": -1.15,
    "yemek": -1.10,
    "evde": -1.05,
    "ofiste": -1.05,
    "yarın": -0.75,
    "bugün": -0.50,
    "thanks": -1.20,
    "meeting": -1.15,
    "tomorrow": -0.95,
    "dinner": -1.15,
    "lunch": -1.15,
    "hello": -0.80,
    "ok": -1.10,
    "okay": -1.10,
    "sure": -0.95,
}
_FALLBACK_INTERCEPT = -1.65


def _extract_linear_coef(estimator: Any) -> np.ndarray | None:
    """Extract linear coefficient vector from LogisticRegression, LinearSVC, or CalibratedClassifierCV."""
    if hasattr(estimator, "coef_"):
        coef = np.asarray(estimator.coef_, dtype=np.float64)
        return coef[0] if coef.ndim > 1 else coef

    if hasattr(estimator, "calibrated_classifiers_"):
        coefs: list[np.ndarray] = []
        for cc in estimator.calibrated_classifiers_:
            inner = getattr(cc, "estimator", None) or getattr(cc, "base_estimator", None)
            if inner is not None and hasattr(inner, "coef_"):
                c = np.asarray(inner.coef_, dtype=np.float64)
                coefs.append(c[0] if c.ndim > 1 else c)
        if coefs:
            return np.mean(coefs, axis=0)

    return None


def _clean_feature_name(raw_name: str) -> str:
    """Strip ColumnTransformer/FeatureUnion prefixes like 'word__' or 'char__'."""
    if "__" in raw_name and not raw_name.startswith("__"):
        prefix, rest = raw_name.split("__", 1)
        if prefix in ("word", "char", "word_tfidf", "char_tfidf", "tfidf_word", "tfidf_char"):
            return rest.strip()
    return raw_name.strip()


class NlpClassifier:
    """Layer 2 on-device NLP classifier with automatic artifact hot-reload."""

    def __init__(
        self,
        joblib_path: Path | str = JOBLIB_MODEL_PATH,
        compact_path: Path | str = COMPACT_MODEL_PATH,
    ) -> None:
        self.joblib_path = Path(joblib_path)
        self.compact_path = Path(compact_path)
        self._lock = threading.RLock()

        self._mode: str = "fallback"  # "joblib" | "compact" | "fallback"
        self._model_version: str = "Built-in Calibrated Turkish/English Lexical Fallback"
        self._loaded_mtime: float = 0.0
        self._last_check_ts: float = 0.0

        # Joblib pipeline components
        self._full_model: Any = None
        self._vectorizer: Any = None
        self._classifier: Any = None
        self._feature_names: list[str] | np.ndarray | None = None
        self._coef: np.ndarray | None = None

        # Compact JSON model components
        self._compact_vocab: dict[str, int] = {}
        self._compact_idf: np.ndarray | None = None
        self._compact_coef: np.ndarray | None = None
        self._compact_intercept: float = 0.0

        self.reload(force=True)

    @property
    def model_loaded(self) -> bool:
        """True if a trained artifact (joblib or compact JSON) is loaded."""
        self.reload_if_needed()
        return self._mode in ("joblib", "compact")

    @property
    def model_version(self) -> str:
        self.reload_if_needed()
        return self._model_version

    def reload_if_needed(self) -> None:
        now = time.monotonic()
        if now - self._last_check_ts < 2.0:
            return
        self._last_check_ts = now
        self.reload(force=False)

    def reload(self, force: bool = False) -> None:
        with self._lock:
            # Prefer joblib artifact
            if self.joblib_path.exists():
                mtime = os.path.getmtime(self.joblib_path)
                if not force and self._mode == "joblib" and mtime == self._loaded_mtime:
                    return
                if self._try_load_joblib(mtime):
                    return

            # Secondary: compact JSON model
            if self.compact_path.exists():
                mtime = os.path.getmtime(self.compact_path)
                if not force and self._mode == "compact" and mtime == self._loaded_mtime:
                    return
                if self._try_load_compact(mtime):
                    return

            # Fallback
            if self._mode != "fallback":
                self._mode = "fallback"
                self._model_version = "Built-in Calibrated Turkish/English Lexical Fallback"
                self._full_model = None
                self._vectorizer = None
                self._classifier = None
                self._coef = None
                self._feature_names = None

    def _try_load_joblib(self, mtime: float) -> bool:
        try:
            obj = joblib.load(self.joblib_path)
            model_name = "Dual Word+Char TF-IDF + Calibrated Logistic Regression"
            pipeline = None
            vectorizer = None
            classifier = None
            precomputed_coef = None
            precomputed_names = None

            if isinstance(obj, dict):
                model_name = str(obj.get("model_name") or obj.get("name") or model_name)
                pipeline = obj.get("pipeline") or obj.get("model")
                vectorizer = obj.get("vectorizer") or obj.get("features")
                classifier = obj.get("classifier") or obj.get("estimator")
                base_clf = obj.get("base_classifier")
                if obj.get("feature_weights") is not None:
                    precomputed_coef = np.asarray(obj["feature_weights"], dtype=np.float64).ravel()
                elif base_clf is not None:
                    precomputed_coef = _extract_linear_coef(base_clf)
                if obj.get("feature_names") is not None:
                    precomputed_names = obj["feature_names"]
            else:
                pipeline = obj

            if pipeline is not None and hasattr(pipeline, "steps"):
                steps = pipeline.steps
                if len(steps) >= 2:
                    vectorizer = steps[0][1] if len(steps) == 2 else pipeline[:-1]
                    classifier = steps[-1][1]
                self._full_model = pipeline
                self._classifier = classifier
            elif vectorizer is not None and classifier is not None:
                self._full_model = None
                self._classifier = classifier
            elif pipeline is not None and hasattr(pipeline, "predict_proba"):
                self._full_model = pipeline
                self._classifier = pipeline
            else:
                return False

            self._vectorizer = vectorizer
            if precomputed_coef is not None:
                self._coef = precomputed_coef
            elif classifier is not None:
                self._coef = _extract_linear_coef(classifier)
            else:
                self._coef = None

            if precomputed_names is not None:
                self._feature_names = precomputed_names
            elif vectorizer is not None and hasattr(vectorizer, "get_feature_names_out"):
                try:
                    self._feature_names = vectorizer.get_feature_names_out()
                except Exception:
                    self._feature_names = None
            else:
                self._feature_names = None

            self._mode = "joblib"
            self._model_version = model_name
            self._loaded_mtime = mtime
            return True
        except Exception:
            return False

    def _try_load_compact(self, mtime: float) -> bool:
        try:
            data = json.loads(self.compact_path.read_text(encoding="utf-8"))
            vocab = data.get("vocabulary") or data.get("vocab")
            idf = data.get("idf")
            coef = data.get("coef") or data.get("weights")
            intercept = float(data.get("intercept", 0.0))
            if not vocab or not coef:
                return False
            self._compact_vocab = {str(k): int(v) for k, v in vocab.items()}
            self._compact_idf = np.asarray(idf, dtype=np.float64) if idf else None
            self._compact_coef = np.asarray(coef, dtype=np.float64)
            self._compact_intercept = intercept
            self._mode = "compact"
            self._model_version = str(
                data.get("model_name") or "Compact Word TF-IDF Logistic Regression"
            )
            self._loaded_mtime = mtime
            return True
        except Exception:
            return False

    def analyze(self, text: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        self.reload_if_needed()

        processed = preprocess_for_nlp(text or "")
        if not processed:
            return {
                "score": 0,
                "probability": 0.0,
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 3),
                "model_version": self._model_version,
                "top_contributors": [],
            }

        with self._lock:
            mode = self._mode
            if mode == "joblib":
                prob, contributors = self._predict_joblib(processed)
            elif mode == "compact":
                prob, contributors = self._predict_compact(processed)
            else:
                prob, contributors = self._predict_fallback(processed)

        prob = max(0.0, min(1.0, float(prob)))
        score = max(0, min(100, int(round(prob * 100.0))))
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        return {
            "score": score,
            "probability": round(prob, 4),
            "latency_ms": latency_ms,
            "model_version": self._model_version,
            "top_contributors": contributors[:8],
        }

    def _predict_joblib(self, processed: str) -> tuple[float, list[dict[str, Any]]]:
        X = None
        if self._full_model is not None:
            prob = float(self._full_model.predict_proba([processed])[0][1])
            if self._vectorizer is not None:
                X = self._vectorizer.transform([processed])
        else:
            X = self._vectorizer.transform([processed])
            prob = float(self._classifier.predict_proba(X)[0][1])

        contributors: list[dict[str, Any]] = []
        if (
            X is not None
            and self._coef is not None
            and self._feature_names is not None
        ):
            try:
                row = X.tocoo()
                scored: list[tuple[float, str, float]] = []
                n_coef = len(self._coef)
                n_names = len(self._feature_names)
                for idx, val in zip(row.col, row.data):
                    if idx >= n_coef or idx >= n_names:
                        continue
                    contrib = float(val * self._coef[idx])
                    if abs(contrib) < 1e-4:
                        continue
                    raw_feat = str(self._feature_names[idx])
                    clean_tok = _clean_feature_name(raw_feat)
                    if not clean_tok or len(clean_tok) < 2:
                        continue
                    # Give slight display priority to word/structural tokens over tiny char fragments
                    is_char = raw_feat.startswith(("char__", "char_tfidf__"))
                    rank_val = abs(contrib) * (0.72 if is_char and len(clean_tok) <= 3 else 1.0)
                    scored.append((rank_val, clean_tok, contrib))

                scored.sort(key=lambda item: -item[0])
                seen: set[str] = set()
                for _, tok, contrib in scored:
                    key = tok.lower()
                    if key in seen:
                        continue
                    seen.add(key)
                    contributors.append(
                        {
                            "token": tok,
                            "weight": round(contrib, 4),
                            "direction": "risk" if contrib > 0 else "safe",
                        }
                    )
                    if len(contributors) >= 8:
                        break
            except Exception:
                contributors = []

        return prob, contributors

    def _predict_compact(self, processed: str) -> tuple[float, list[dict[str, Any]]]:
        tokens = _WORD_RE.findall(processed)
        ngrams = list(tokens) + [f"{tokens[i]} {tokens[i + 1]}" for i in range(len(tokens) - 1)]
        counts: dict[int, float] = {}
        idx_to_tok: dict[int, str] = {}
        for ng in ngrams:
            idx = self._compact_vocab.get(ng)
            if idx is not None:
                counts[idx] = counts.get(idx, 0.0) + 1.0
                idx_to_tok[idx] = ng

        if not counts or self._compact_coef is None:
            prob = 1.0 / (1.0 + math.exp(-self._compact_intercept))
            return prob, []

        # L2-normalized sublinear TF-IDF
        vals: dict[int, float] = {}
        norm_sq = 0.0
        for idx, cnt in counts.items():
            tf = 1.0 + math.log(cnt)
            idf_v = float(self._compact_idf[idx]) if self._compact_idf is not None else 1.0
            v = tf * idf_v
            vals[idx] = v
            norm_sq += v * v
        norm = math.sqrt(norm_sq) or 1.0

        logit = self._compact_intercept
        contribs: list[tuple[float, str]] = []
        for idx, v in vals.items():
            w_val = (v / norm) * float(self._compact_coef[idx])
            logit += w_val
            contribs.append((w_val, idx_to_tok[idx]))

        prob = 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, logit))))
        contribs.sort(key=lambda x: -abs(x[0]))
        top = [
            {
                "token": tok,
                "weight": round(w, 4),
                "direction": "risk" if w > 0 else "safe",
            }
            for w, tok in contribs[:8]
        ]
        return prob, top

    def _predict_fallback(self, processed: str) -> tuple[float, list[dict[str, Any]]]:
        tokens = _WORD_RE.findall(processed)
        bigrams = [f"{tokens[i]} {tokens[i + 1]}" for i in range(len(tokens) - 1)]
        candidates = list(dict.fromkeys(tokens + bigrams))

        logit = _FALLBACK_INTERCEPT
        contribs: list[tuple[float, str]] = []
        for tok in candidates:
            w = _FALLBACK_WEIGHTS.get(tok)
            if w is None and tok.startswith("__"):
                w = _FALLBACK_WEIGHTS.get(tok.upper())
            if w is not None:
                logit += w
                contribs.append((w, tok))

        prob = 1.0 / (1.0 + math.exp(-max(-15.0, min(15.0, logit))))
        contribs.sort(key=lambda x: -abs(x[0]))
        top = [
            {
                "token": tok,
                "weight": round(w, 4),
                "direction": "risk" if w > 0 else "safe",
            }
            for w, tok in contribs[:8]
        ]
        return prob, top
