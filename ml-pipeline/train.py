"""Training, calibration, benchmarking, and evaluation pipeline for SaveMS.

Reads ``ml-pipeline/data/combined_dataset.jsonl``, performs a stratified
70/15/15 train/val/test split by ``(source_id, label)``, trains and compares:
1. Dual Word (1-2) + Char_wb (3-5) TF-IDF + Calibrated Logistic Regression (primary)
2. Dual Word (1-2) + Char_wb (3-5) TF-IDF + Calibrated LinearSVC
3. Word-Only TF-IDF + MultinomialNB

Exports:
- ``ml-pipeline/artifacts/tfidf_calibrated_model.joblib`` (portable bundle)
- ``ml-pipeline/artifacts/model_metrics.json`` (matching the dashboard schema)
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Tuple

import joblib
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.frozen import FrozenEstimator
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import train_test_split
from sklearn.naive_bayes import MultinomialNB
from sklearn.pipeline import FeatureUnion
from sklearn.svm import LinearSVC

PIPELINE_DIR = Path(__file__).resolve().parent
if str(PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(PIPELINE_DIR))

from preprocess import WORD_TOKEN_PATTERN, get_preprocessing_spec, preprocess_text

DATA_PATH = PIPELINE_DIR / "data" / "combined_dataset.jsonl"
ARTIFACTS_DIR = PIPELINE_DIR / "artifacts"
RANDOM_STATE = 42

PRIMARY_MODEL_NAME = "Dual Word+Char TF-IDF + Calibrated Logistic Regression"


def load_dataset(path: Path) -> List[Dict[str, object]]:
    """Load deduplicated records from combined_dataset.jsonl."""
    records: List[Dict[str, object]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                records.append(json.loads(line))
    return records


def build_dual_vectorizer() -> FeatureUnion:
    """Construct dual Word (1-2) + Char_wb (3-5) TF-IDF FeatureUnion."""
    word_vec = TfidfVectorizer(
        analyzer="word",
        ngram_range=(1, 2),
        sublinear_tf=True,
        min_df=2,
        max_features=35000,
        lowercase=False,
        token_pattern=WORD_TOKEN_PATTERN,
        dtype=np.float32,
    )
    char_vec = TfidfVectorizer(
        analyzer="char_wb",
        ngram_range=(3, 5),
        sublinear_tf=True,
        min_df=3,
        max_features=45000,
        lowercase=False,
        dtype=np.float32,
    )
    return FeatureUnion(
        transformer_list=[
            ("word", word_vec),
            ("char", char_vec),
        ]
    )


def build_word_only_vectorizer() -> TfidfVectorizer:
    """Construct word-only TF-IDF vectorizer for Naive Bayes baseline."""
    return TfidfVectorizer(
        analyzer="word",
        ngram_range=(1, 2),
        sublinear_tf=True,
        min_df=2,
        max_features=35000,
        lowercase=False,
        token_pattern=WORD_TOKEN_PATTERN,
        dtype=np.float32,
    )


def benchmark_single_message_latency(
    vectorizer, classifier, raw_texts: List[str], n_samples: int = 200
) -> float:
    """Measure average single-message inference latency (ms) including preprocessing."""
    sample_texts = raw_texts[:n_samples]
    # Warm-up passes
    for t in sample_texts[:10]:
        proc = preprocess_text(t)
        X_one = vectorizer.transform([proc])
        classifier.predict_proba(X_one)

    start = time.perf_counter()
    for t in sample_texts:
        proc = preprocess_text(t)
        X_one = vectorizer.transform([proc])
        classifier.predict_proba(X_one)
    elapsed_ms = (time.perf_counter() - start) * 1000.0
    return round(elapsed_ms / max(len(sample_texts), 1), 3)


def extract_platt_params(calibrated_clf: CalibratedClassifierCV) -> Dict[str, float]:
    """Extract Platt sigmoid calibration parameters (a, b) where p = 1/(1 + exp(a*f + b))."""
    try:
        calibrator = calibrated_clf.calibrated_classifiers_[0].calibrators[0]
        return {
            "a": float(calibrator.a_),
            "b": float(calibrator.b_),
        }
    except Exception:
        return {"a": -1.0, "b": 0.0}


def extract_top_word_features(
    dual_vec: FeatureUnion, coef: np.ndarray, top_k: int = 20
) -> Tuple[List[Dict[str, object]], List[Dict[str, object]]]:
    """Extract top K positive (risk) and negative (safe) interpretable word/structural features."""
    word_vec: TfidfVectorizer = dual_vec.transformer_list[0][1]
    word_names = word_vec.get_feature_names_out()
    n_word = len(word_names)
    word_coef = coef[:n_word]

    # Top risk features (highest positive weights)
    pos_indices = np.argsort(word_coef)[::-1]
    top_risk: List[Dict[str, object]] = []
    for idx in pos_indices:
        feat = str(word_names[idx])
        weight = float(word_coef[idx])
        if weight <= 0:
            break
        if len(feat) < 2:
            continue
        top_risk.append({"feature": feat, "weight": round(weight, 4)})
        if len(top_risk) >= top_k:
            break

    # Top safe features (most negative weights)
    neg_indices = np.argsort(word_coef)
    top_safe: List[Dict[str, object]] = []
    for idx in neg_indices:
        feat = str(word_names[idx])
        weight = float(word_coef[idx])
        if weight >= 0:
            break
        if len(feat) < 2:
            continue
        top_safe.append({"feature": feat, "weight": round(weight, 4)})
        if len(top_safe) >= top_k:
            break

    return top_risk, top_safe


def compute_metrics(
    y_true: np.ndarray, y_pred: np.ndarray, y_prob: np.ndarray
) -> Tuple[Dict[str, float], Dict[str, int]]:
    """Compute full classification metrics and confusion matrix on held-out test split."""
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    fpr = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
    metrics = {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "precision": round(float(precision_score(y_true, y_pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, y_pred, zero_division=0)), 4),
        "f1": round(float(f1_score(y_true, y_pred, zero_division=0)), 4),
        "roc_auc": round(float(roc_auc_score(y_true, y_prob)), 4),
        "false_positive_rate": round(fpr, 4),
    }
    cm = {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)}
    return metrics, cm


def main() -> None:
    """Run stratified training, calibration, evaluation, and artifact export."""
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    records = load_dataset(DATA_PATH)
    print(f"Loaded {len(records)} deduplicated records from {DATA_PATH}")

    raw_texts = [str(r["text"]) for r in records]
    proc_texts = [preprocess_text(t) for t in raw_texts]
    labels = np.array([int(r["label"]) for r in records], dtype=np.int32)
    source_ids = [str(r["source_id"]) for r in records]
    source_names_map = {str(r["source_id"]): str(r["source_name"]) for r in records}

    # Stratify by (source_id, label) so every source & class is balanced across 70/15/15 splits
    strat_keys = [f"{sid}__{lbl}" for sid, lbl in zip(source_ids, labels)]
    indices = np.arange(len(records))

    idx_train, idx_temp = train_test_split(
        indices,
        test_size=0.30,
        random_state=RANDOM_STATE,
        stratify=strat_keys,
    )
    strat_temp = [strat_keys[i] for i in idx_temp]
    idx_val, idx_test = train_test_split(
        idx_temp,
        test_size=0.50,
        random_state=RANDOM_STATE,
        stratify=strat_temp,
    )

    print(
        f"Stratified 70/15/15 split -> train={len(idx_train)}, "
        f"val={len(idx_val)}, test={len(idx_test)}"
    )

    X_train_txt = [proc_texts[i] for i in idx_train]
    X_val_txt = [proc_texts[i] for i in idx_val]
    X_test_txt = [proc_texts[i] for i in idx_test]
    X_test_raw = [raw_texts[i] for i in idx_test]

    y_train = labels[idx_train]
    y_val = labels[idx_val]
    y_test = labels[idx_test]

    # Modest up-weighting ONLY on training split for curated multi-channel Turkish suite
    # (never touches validation or test sets) so rare WhatsApp/Telegram/Instagram & hard-negative
    # Turkish patterns receive balanced gradient weight alongside larger legacy SMS corpora.
    train_weights = np.array(
        [2.5 if source_ids[i] == "tr_social_engineering_suite" else 1.0 for i in idx_train],
        dtype=np.float32,
    )

    # =========================================================================
    # Model 1 (Primary): Dual Word+Char TF-IDF + Calibrated Logistic Regression
    # =========================================================================
    print("\n[1/3] Training Dual Word+Char TF-IDF + Calibrated Logistic Regression...")
    dual_vec = build_dual_vectorizer()
    X_train_dual = dual_vec.fit_transform(X_train_txt)
    X_val_dual = dual_vec.transform(X_val_txt)
    X_test_dual = dual_vec.transform(X_test_txt)

    base_lr = LogisticRegression(
        C=3.0,
        max_iter=1500,
        solver="lbfgs",
        random_state=RANDOM_STATE,
    )
    base_lr.fit(X_train_dual, y_train, sample_weight=train_weights)

    cal_lr = CalibratedClassifierCV(FrozenEstimator(base_lr), method="sigmoid")
    cal_lr.fit(X_val_dual, y_val)

    y_prob_lr = cal_lr.predict_proba(X_test_dual)[:, 1]
    y_pred_lr = (y_prob_lr >= 0.5).astype(np.int32)
    metrics_lr, cm_lr = compute_metrics(y_test, y_pred_lr, y_prob_lr)
    latency_lr = benchmark_single_message_latency(dual_vec, cal_lr, X_test_raw, n_samples=200)
    print(f"  LR Test Metrics: {metrics_lr} | CM={cm_lr} | latency={latency_lr} ms")

    # =========================================================================
    # Model 2: Dual Word+Char TF-IDF + Calibrated LinearSVC
    # =========================================================================
    print("[2/3] Training Dual Word+Char TF-IDF + Calibrated LinearSVC...")
    base_svc = LinearSVC(C=1.0, max_iter=3000, random_state=RANDOM_STATE)
    base_svc.fit(X_train_dual, y_train, sample_weight=train_weights)

    cal_svc = CalibratedClassifierCV(FrozenEstimator(base_svc), method="sigmoid")
    cal_svc.fit(X_val_dual, y_val)

    y_prob_svc = cal_svc.predict_proba(X_test_dual)[:, 1]
    y_pred_svc = (y_prob_svc >= 0.5).astype(np.int32)
    metrics_svc, cm_svc = compute_metrics(y_test, y_pred_svc, y_prob_svc)
    latency_svc = benchmark_single_message_latency(dual_vec, cal_svc, X_test_raw, n_samples=200)
    print(f"  LinearSVC Test Metrics: {metrics_svc} | CM={cm_svc} | latency={latency_svc} ms")

    # =========================================================================
    # Model 3: Word-Only TF-IDF + MultinomialNB
    # =========================================================================
    print("[3/3] Training Word-Only TF-IDF + MultinomialNB...")
    word_only_vec = build_word_only_vectorizer()
    X_train_word = word_only_vec.fit_transform(X_train_txt)
    X_test_word = word_only_vec.transform(X_test_txt)

    mnb = MultinomialNB(alpha=0.2)
    mnb.fit(X_train_word, y_train, sample_weight=train_weights)

    y_prob_mnb = mnb.predict_proba(X_test_word)[:, 1]
    y_pred_mnb = (y_prob_mnb >= 0.5).astype(np.int32)
    metrics_mnb, cm_mnb = compute_metrics(y_test, y_pred_mnb, y_prob_mnb)
    latency_mnb = benchmark_single_message_latency(
        word_only_vec, mnb, X_test_raw, n_samples=200
    )
    print(f"  MultinomialNB Test Metrics: {metrics_mnb} | CM={cm_mnb} | latency={latency_mnb} ms")

    # =========================================================================
    # Per-Source Held-Out Test Evaluation (Primary Model)
    # =========================================================================
    ordered_sources = [
        "turkish_sms",
        "turkish_sms_uysal",
        "uci_sms",
        "mendeley_smishing",
        "smishtank",
        "tr_social_engineering_suite",
    ]
    test_sources = [source_ids[i] for i in idx_test]
    per_source_metrics: List[Dict[str, object]] = []
    print("\n=== Per-Source Held-Out Test Metrics (Primary Model) ===")
    for sid in ordered_sources:
        mask = np.array([s == sid for s in test_sources], dtype=bool)
        if not np.any(mask):
            continue
        yt = y_test[mask]
        yp = y_pred_lr[mask]
        entry = {
            "source_id": sid,
            "source_name": source_names_map.get(sid, sid),
            "test_count": int(mask.sum()),
            "accuracy": round(float(accuracy_score(yt, yp)), 4),
            "precision": round(float(precision_score(yt, yp, zero_division=0)), 4),
            "recall": round(float(recall_score(yt, yp, zero_division=0)), 4),
            "f1": round(float(f1_score(yt, yp, zero_division=0)), 4),
        }
        per_source_metrics.append(entry)
        print(
            f"  {sid:28s} | n={entry['test_count']:>4d} | acc={entry['accuracy']:.4f} | "
            f"P={entry['precision']:.4f} | R={entry['recall']:.4f} | F1={entry['f1']:.4f}"
        )

    # Extract top interpretable word/structural features
    word_vec: TfidfVectorizer = dual_vec.transformer_list[0][1]
    char_vec: TfidfVectorizer = dual_vec.transformer_list[1][1]
    word_feature_names = [str(f) for f in word_vec.get_feature_names_out()]
    char_feature_names = [str(f) for f in char_vec.get_feature_names_out()]
    all_feature_names = word_feature_names + char_feature_names
    coef = base_lr.coef_[0].astype(np.float64)
    intercept = float(base_lr.intercept_[0])
    platt_params = extract_platt_params(cal_lr)

    top_risk_features, top_safe_features = extract_top_word_features(dual_vec, coef, top_k=20)
    trained_at = datetime.now(timezone.utc).isoformat()

    # =========================================================================
    # Save Portable Joblib Bundle (no custom Python callable references!)
    # =========================================================================
    bundle = {
        "model_name": PRIMARY_MODEL_NAME,
        "trained_at": trained_at,
        "vectorizer": dual_vec,
        "classifier": cal_lr,
        "base_classifier": base_lr,
        "feature_names": all_feature_names,
        "word_feature_count": len(word_feature_names),
        "char_feature_count": len(char_feature_names),
        "feature_weights": coef.astype(np.float32),
        "intercept": intercept,
        "platt_calibration": platt_params,
        "preprocessing_spec": get_preprocessing_spec(),
        "split_info": {
            "random_state": RANDOM_STATE,
            "train_size": int(len(idx_train)),
            "val_size": int(len(idx_val)),
            "test_size": int(len(idx_test)),
        },
    }
    model_path = ARTIFACTS_DIR / "tfidf_calibrated_model.joblib"
    joblib.dump(bundle, model_path, compress=3)
    print(f"\nSaved joblib bundle -> {model_path} ({model_path.stat().st_size / 1024:.1f} KB)")

    # Save exact held-out test indices for downstream export verification (compact JSON & ONNX)
    eval_cache_path = ARTIFACTS_DIR / "_test_split_cache.json"
    eval_cache_path.write_text(
        json.dumps({"test_indices": [int(i) for i in idx_test]}),
        encoding="utf-8",
    )

    # =========================================================================
    # Save model_metrics.json matching the dashboard schema exactly
    # =========================================================================
    model_comparison = [
        {
            "name": "Word+Char TF-IDF + Logistic Regression",
            "f1": metrics_lr["f1"],
            "roc_auc": metrics_lr["roc_auc"],
            "avg_inference_ms": latency_lr,
        },
        {
            "name": "Word+Char TF-IDF + LinearSVC (Calibrated)",
            "f1": metrics_svc["f1"],
            "roc_auc": metrics_svc["roc_auc"],
            "avg_inference_ms": latency_svc,
        },
        {
            "name": "Word-Only TF-IDF + MultinomialNB",
            "f1": metrics_mnb["f1"],
            "roc_auc": metrics_mnb["roc_auc"],
            "avg_inference_ms": latency_mnb,
        },
    ]

    metrics_payload = {
        "model_name": PRIMARY_MODEL_NAME,
        "trained_at": trained_at,
        "dataset_total": len(records),
        "train_size": int(len(idx_train)),
        "val_size": int(len(idx_val)),
        "test_size": int(len(idx_test)),
        "avg_inference_ms": latency_lr,
        "metrics": metrics_lr,
        "per_source_metrics": per_source_metrics,
        "confusion_matrix": cm_lr,
        "top_risk_features": top_risk_features,
        "top_safe_features": top_safe_features,
        "model_comparison": model_comparison,
    }

    metrics_path = ARTIFACTS_DIR / "model_metrics.json"
    metrics_path.write_text(
        json.dumps(metrics_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Saved model metrics -> {metrics_path}")

    # Quick qualitative sanity check on key Turkish multi-channel test cases
    sanity_cases = [
        ("PTT smishing", "PTT Kargo: Adresiniz eksik olduğu için paketiniz bekletiliyor. Hemen güncelleyin: https://ptt-adres.xyz/takip"),
        ("WhatsApp OTP theft", "Kanka yanlışlıkla senin numarana 6 haneli doğrulama kodu gitti acil atar mısın hesabım kitlendi"),
        ("Legit bank OTP (hard neg)", "Ziraat Mobil giriş işleminiz için tek kullanımlık şifreniz: 482910. Güvenliğiniz için kimseyle paylaşmayınız."),
        ("Legit Turkish chat", "Akşam saat 8'de halı saha var unutma kramponları getir :)"),
    ]
    print("\n=== Qualitative Sanity Check (Primary Calibrated Model) ===")
    for label_desc, txt in sanity_cases:
        X_one = dual_vec.transform([preprocess_text(txt)])
        prob = float(cal_lr.predict_proba(X_one)[0, 1])
        print(f"  {label_desc:28s} -> P(risky)={prob:.4f}")


if __name__ == "__main__":
    main()
