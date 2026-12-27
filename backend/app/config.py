"""Central configuration and shared filesystem paths for SaveMS backend."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_ROOT / "backend"
DATA_DIR = BACKEND_DIR / "data"
DB_PATH = DATA_DIR / "savems.db"

ML_PIPELINE_DIR = PROJECT_ROOT / "ml-pipeline"
ML_DATA_DIR = ML_PIPELINE_DIR / "data"
ML_ARTIFACTS_DIR = ML_PIPELINE_DIR / "artifacts"

COMBINED_DATASET_PATH = ML_DATA_DIR / "combined_dataset.jsonl"
DATASET_MANIFEST_PATH = ML_DATA_DIR / "dataset_manifest.json"
THREAT_DOMAINS_PATH = ML_DATA_DIR / "threat_domains.json"

JOBLIB_MODEL_PATH = ML_ARTIFACTS_DIR / "tfidf_calibrated_model.joblib"
COMPACT_MODEL_PATH = ML_ARTIFACTS_DIR / "compact_tfidf_model.json"
MODEL_METRICS_PATH = ML_ARTIFACTS_DIR / "model_metrics.json"

DEFAULT_SETTINGS: dict[str, str] = {
    "suspicious_threshold": "40",
    "high_threshold": "70",
    "contact_trust_offset": "18",
    "enable_live_reputation": "true",
    "auto_dismiss_ms": "7000",
}

DOMAIN_CACHE_TTL_SECONDS = 24 * 60 * 60  # 24 hours
