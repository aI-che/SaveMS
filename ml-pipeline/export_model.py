"""Export trained SaveMS classifier to compact mobile JSON and ONNX formats.

Produces:
1. ``ml-pipeline/artifacts/compact_tfidf_model.json``
   Compact (~400-800 KB) vocabulary + IDF + linear weight + Platt calibration
   export keeping the top 8,000 most informative word & char_wb features for
   offline Android/Kotlin inference, verified on the held-out test set.
2. ``ml-pipeline/artifacts/smishing_classifier.onnx``
   ONNX Runtime-verified calibrated linear classifier taking sparse-to-dense
   TF-IDF float32 feature vectors and outputting exact calibrated probabilities.
"""

from __future__ import annotations

import copy
import json
import math
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Tuple

import joblib
import numpy as np
import onnxruntime as ort
from skl2onnx import convert_sklearn
from skl2onnx.common.data_types import FloatTensorType
from sklearn.metrics import accuracy_score, f1_score, roc_auc_score

PIPELINE_DIR = Path(__file__).resolve().parent
if str(PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(PIPELINE_DIR))

from preprocess import WORD_TOKEN_PATTERN, preprocess_text

DATA_PATH = PIPELINE_DIR / "data" / "combined_dataset.jsonl"
ARTIFACTS_DIR = PIPELINE_DIR / "artifacts"
MODEL_BUNDLE_PATH = ARTIFACTS_DIR / "tfidf_calibrated_model.joblib"
TEST_CACHE_PATH = ARTIFACTS_DIR / "_test_split_cache.json"

WORD_TOKEN_RE = re.compile(WORD_TOKEN_PATTERN)


def _load_test_split() -> Tuple[List[str], np.ndarray]:
    """Load exact held-out test messages and labels saved during training."""
    records: List[Dict[str, object]] = []
    with DATA_PATH.open("r", encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                records.append(json.loads(line))
    test_indices = json.loads(TEST_CACHE_PATH.read_text(encoding="utf-8"))["test_indices"]
    texts = [str(records[i]["text"]) for i in test_indices]
    labels = np.array([int(records[i]["label"]) for i in test_indices], dtype=np.int32)
    return texts, labels


def _compact_predict_proba(compact_model: Dict[str, object], raw_text: str) -> float:
    """Pure-Python reference replica of the offline Android/Kotlin compact inference."""
    proc = preprocess_text(raw_text)
    word_vocab: Dict[str, List[float]] = compact_model["word_vocab"]  # type: ignore[assignment]
    char_vocab: Dict[str, List[float]] = compact_model["char_vocab"]  # type: ignore[assignment]

    # 1. Word unigrams & bigrams
    tokens = WORD_TOKEN_RE.findall(proc)
    word_counts: Counter[str] = Counter(tokens)
    for i in range(len(tokens) - 1):
        word_counts[f"{tokens[i]} {tokens[i + 1]}"] += 1

    word_tfidf: Dict[str, float] = {}
    word_norm_sq = 0.0
    for term, count in word_counts.items():
        entry = word_vocab.get(term)
        if entry is not None:
            val = (1.0 + math.log(count)) * entry[0]
            word_tfidf[term] = val
            word_norm_sq += val * val

    word_dot = 0.0
    if word_norm_sq > 0.0:
        inv_norm = 1.0 / math.sqrt(word_norm_sq)
        for term, val in word_tfidf.items():
            word_dot += (val * inv_norm) * word_vocab[term][1]

    # 2. Char_wb 3-5 n-grams (matching sklearn TfidfVectorizer analyzer='char_wb')
    char_counts: Counter[str] = Counter()
    for w in re.findall(r"(?u)\b\w+\b", proc):
        padded = f" {w} "
        plen = len(padded)
        for n in (3, 4, 5):
            if plen >= n:
                for i in range(plen - n + 1):
                    char_counts[padded[i : i + n]] += 1

    char_tfidf: Dict[str, float] = {}
    char_norm_sq = 0.0
    for gram, count in char_counts.items():
        entry = char_vocab.get(gram)
        if entry is not None:
            val = (1.0 + math.log(count)) * entry[0]
            char_tfidf[gram] = val
            char_norm_sq += val * val

    char_dot = 0.0
    if char_norm_sq > 0.0:
        inv_norm = 1.0 / math.sqrt(char_norm_sq)
        for gram, val in char_tfidf.items():
            char_dot += (val * inv_norm) * char_vocab[gram][1]

    decision = float(compact_model["intercept"]) + word_dot + char_dot  # type: ignore[arg-type]
    platt = compact_model["platt_calibration"]  # type: ignore[assignment]
    z = float(platt["a"]) * decision + float(platt["b"])
    z = max(-40.0, min(40.0, z))
    return 1.0 / (1.0 + math.exp(z))


def export_compact_json(
    bundle: Dict[str, object],
    test_texts: List[str],
    test_labels: np.ndarray,
    max_word_features: int = 4000,
    max_char_features: int = 4000,
) -> Path:
    """Export top 8,000 most informative word+char features to compact JSON for Kotlin."""
    dual_vec = bundle["vectorizer"]
    word_vec = dual_vec.transformer_list[0][1]  # type: ignore[attr-defined]
    char_vec = dual_vec.transformer_list[1][1]  # type: ignore[attr-defined]

    word_names = word_vec.get_feature_names_out()
    char_names = char_vec.get_feature_names_out()
    n_word = len(word_names)

    weights = np.asarray(bundle["feature_weights"], dtype=np.float64)
    word_weights = weights[:n_word]
    char_weights = weights[n_word:]

    word_idf = np.asarray(word_vec.idf_, dtype=np.float64)
    char_idf = np.asarray(char_vec.idf_, dtype=np.float64)

    # Always preserve structural indicator tokens + top features by absolute weight
    word_order = np.argsort(np.abs(word_weights))[::-1]
    selected_word_idx = list(word_order[:max_word_features])
    selected_word_set = set(selected_word_idx)
    for idx, name in enumerate(word_names):
        if str(name).startswith("__") and str(name).endswith("__") and idx not in selected_word_set:
            selected_word_idx.append(idx)
            selected_word_set.add(idx)

    char_order = np.argsort(np.abs(char_weights))[::-1]
    selected_char_idx = list(char_order[:max_char_features])

    word_vocab = {
        str(word_names[i]): [round(float(word_idf[i]), 4), round(float(word_weights[i]), 4)]
        for i in selected_word_idx
    }
    char_vocab = {
        str(char_names[i]): [round(float(char_idf[i]), 4), round(float(char_weights[i]), 4)]
        for i in selected_char_idx
    }

    compact_payload: Dict[str, object] = {
        "model_name": bundle["model_name"],
        "version": "1.0.0",
        "trained_at": bundle["trained_at"],
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "total_features": len(word_vocab) + len(char_vocab),
        "word_feature_count": len(word_vocab),
        "char_feature_count": len(char_vocab),
        "word_ngram_range": [1, 2],
        "char_ngram_range": [3, 5],
        "sublinear_tf": True,
        "norm": "l2",
        "intercept": round(float(bundle["intercept"]), 6),  # type: ignore[arg-type]
        "platt_calibration": {
            "a": round(float(bundle["platt_calibration"]["a"]), 6),  # type: ignore[index]
            "b": round(float(bundle["platt_calibration"]["b"]), 6),  # type: ignore[index]
        },
        "preprocessing_spec": bundle["preprocessing_spec"],
        "word_vocab": word_vocab,
        "char_vocab": char_vocab,
    }

    out_path = ARTIFACTS_DIR / "compact_tfidf_model.json"
    # Compact separators keep mobile asset lightweight (~400-600 KB)
    out_path.write_text(
        json.dumps(compact_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    # Verify offline compact model accuracy on the held-out test split
    probs = np.array([_compact_predict_proba(compact_payload, t) for t in test_texts])
    preds = (probs >= 0.5).astype(np.int32)
    acc = accuracy_score(test_labels, preds)
    f1 = f1_score(test_labels, preds, zero_division=0)
    auc = roc_auc_score(test_labels, probs)
    size_kb = out_path.stat().st_size / 1024.0
    print(
        f"[Compact JSON] Exported {len(word_vocab)} word + {len(char_vocab)} char features -> "
        f"{out_path} ({size_kb:.1f} KB)"
    )
    print(
        f"[Compact JSON] Held-out test verification -> "
        f"acc={acc:.4f}, f1={f1:.4f}, roc_auc={auc:.4f}"
    )
    return out_path


def export_onnx_model(
    bundle: Dict[str, object], test_texts: List[str]
) -> Path:
    """Export calibrated LogisticRegression to ONNX and verify with onnxruntime.

    Folds the Platt sigmoid parameters (a, b) directly into an equivalent
    LogisticRegression so ``p = 1 / (1 + exp(-(w_eff^T x + b_eff)))`` matches
    the validation-calibrated probabilities exactly while maintaining full
    ONNX LinearClassifier compatibility.
    """
    dual_vec = bundle["vectorizer"]
    cal_lr = bundle["classifier"]
    base_lr = bundle["base_classifier"]
    platt = bundle["platt_calibration"]

    a = float(platt["a"])  # type: ignore[index]
    b = float(platt["b"])  # type: ignore[index]

    # Fold Platt calibration into an equivalent LogisticRegression copy
    calibrated_equiv_lr = copy.deepcopy(base_lr)
    calibrated_equiv_lr.coef_ = (-a * np.asarray(base_lr.coef_, dtype=np.float64))  # type: ignore[attr-defined]
    calibrated_equiv_lr.intercept_ = (
        -(a * np.asarray(base_lr.intercept_, dtype=np.float64) + b)  # type: ignore[attr-defined]
    )

    n_features = int(calibrated_equiv_lr.coef_.shape[1])
    initial_type = [("tfidf_features", FloatTensorType([None, n_features]))]

    onnx_model = convert_sklearn(
        calibrated_equiv_lr,
        initial_types=initial_type,
        options={id(calibrated_equiv_lr): {"zipmap": False}},
        target_opset=17,
    )

    out_path = ARTIFACTS_DIR / "smishing_classifier.onnx"
    out_path.write_bytes(onnx_model.SerializeToString())

    # Verify ONNX Runtime inference matches sklearn calibrated probabilities
    sample_proc = [preprocess_text(t) for t in test_texts[:100]]
    X_sample = dual_vec.transform(sample_proc).toarray().astype(np.float32)  # type: ignore[attr-defined]
    sklearn_probs = cal_lr.predict_proba(dual_vec.transform(sample_proc))[:, 1]  # type: ignore[attr-defined]

    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name
    ort_outputs = sess.run(None, {input_name: X_sample})
    onnx_probs = ort_outputs[1][:, 1]

    max_diff = float(np.max(np.abs(sklearn_probs - onnx_probs)))
    size_kb = out_path.stat().st_size / 1024.0
    print(
        f"[ONNX] Exported calibrated classifier ({n_features} features) -> "
        f"{out_path} ({size_kb:.1f} KB)"
    )
    print(f"[ONNX] ONNX Runtime verification on 100 test messages -> max_abs_diff={max_diff:.6f}")
    if max_diff > 1e-3:
        raise RuntimeError(f"ONNX verification mismatch too large: {max_diff}")
    return out_path


def main() -> None:
    """Run compact JSON and ONNX export + verification."""
    bundle = joblib.load(MODEL_BUNDLE_PATH)
    test_texts, test_labels = _load_test_split()

    export_compact_json(bundle, test_texts, test_labels, max_word_features=4000, max_char_features=4000)
    export_onnx_model(bundle, test_texts)


if __name__ == "__main__":
    main()
