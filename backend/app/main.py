"""SaveMS FastAPI Backend Application.

Implements all endpoints defined in the dashboard schema with strict privacy-by-architecture.
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.config import (
    COMBINED_DATASET_PATH,
    COMPACT_MODEL_PATH,
    DATASET_MANIFEST_PATH,
    DB_PATH,
    JOBLIB_MODEL_PATH,
    MODEL_METRICS_PATH,
    THREAT_DOMAINS_PATH,
)
from app.db.storage import Storage
from app.engine.decision_engine import DecisionEngine
from app.engine.nlp_classifier import NlpClassifier
from app.engine.rule_engine import RuleEngine
from app.reputation.service import ReputationService
from app.reputation.threat_intel import ThreatIntelIndex
from app.schemas import (
    AnalyzeFullRequest,
    AnalyzeFullResponse,
    FeedbackSafeRequest,
    ReputationDomainRequest,
    SettingsSchema,
    SettingsUpdateRequest,
)


def _load_json_file(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _matches_sample_filters(
    sample: dict[str, Any],
    source: str | None,
    category: str | None,
    label: int | None,
    q_lower: str | None,
) -> bool:
    if source and str(sample.get("source_id", "")).lower() != source.lower():
        return False
    if category and str(sample.get("category", "")).lower() != category.lower():
        return False
    if label is not None and int(sample.get("label", -1)) != label:
        return False
    if q_lower:
        haystack = " ".join(
            [
                str(sample.get("text", "")),
                str(sample.get("sender", "")),
                str(sample.get("category", "")),
                str(sample.get("source_name", "")),
            ]
        ).lower()
        if q_lower not in haystack:
            return False
    return True


def create_app(
    db_path: Path | str = DB_PATH,
    joblib_model_path: Path | str = JOBLIB_MODEL_PATH,
    compact_model_path: Path | str = COMPACT_MODEL_PATH,
    threat_domains_path: Path | str = THREAT_DOMAINS_PATH,
    manifest_path: Path | str = DATASET_MANIFEST_PATH,
    combined_dataset_path: Path | str = COMBINED_DATASET_PATH,
    model_metrics_path: Path | str = MODEL_METRICS_PATH,
) -> FastAPI:
    app = FastAPI(
        title="SaveMS — Privacy-First Messaging Phishing & Smishing Detection API",
        version="1.0.0",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost",
            "http://localhost:3000",
            "http://localhost:5173",
            "http://localhost:5174",
            "http://localhost:8000",
            "http://127.0.0.1",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:5173",
            "http://127.0.0.1:5174",
            "http://127.0.0.1:8000",
        ],
        allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    storage = Storage(db_path=db_path)
    rule_engine = RuleEngine()
    nlp_classifier = NlpClassifier(
        joblib_path=joblib_model_path,
        compact_path=compact_model_path,
    )
    threat_intel = ThreatIntelIndex(feed_path=threat_domains_path)
    reputation_service = ReputationService(storage=storage, threat_intel=threat_intel)
    decision_engine = DecisionEngine()

    manifest_file = Path(manifest_path)
    combined_file = Path(combined_dataset_path)
    metrics_file = Path(model_metrics_path)

    # Expose services on app.state for direct inspection/testing
    app.state.storage = storage
    app.state.rule_engine = rule_engine
    app.state.nlp_classifier = nlp_classifier
    app.state.threat_intel = threat_intel
    app.state.reputation_service = reputation_service
    app.state.decision_engine = decision_engine

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------
    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "model_loaded": nlp_classifier.model_loaded,
            "threat_domains_loaded": threat_intel.count,
            "db_ready": storage.is_ready(),
        }

    # ------------------------------------------------------------------
    # Layer 1 + 2 + 3 + 4 Full Analysis Pipeline
    # ------------------------------------------------------------------
    @app.post("/api/analyze/full", response_model=AnalyzeFullResponse)
    async def analyze_full(req: AnalyzeFullRequest) -> dict[str, Any]:
        t_total_start = time.perf_counter()
        timestamp = datetime.now(timezone.utc).isoformat()
        settings = storage.get_settings()

        # On-device Layers 1 & 2 (never transmit text or sender)
        rule_raw = rule_engine.analyze(req.text)
        nlp_result = nlp_classifier.analyze(req.text)
        on_device_latency_ms = round(
            float(rule_raw["latency_ms"]) + float(nlp_result["latency_ms"]), 3
        )

        extracted_domains: list[str] = list(rule_raw["extracted_domains"])
        extracted_urls: list[str] = list(rule_raw["extracted_urls"])

        # Layer 3: Domain-only reputation check (ONLY when URLs/domains exist AND enabled)
        should_invoke_rep = bool(
            (extracted_domains or extracted_urls)
            and req.enable_live_reputation
            and settings["enable_live_reputation"]
        )

        if should_invoke_rep:
            rep_result = await reputation_service.check_domains(
                domains=extracted_domains,
                urls=extracted_urls,
                live_lookup=True,
            )
            outbound_payload: dict[str, Any] | None = {
                "domains": extracted_domains,
                "urls": extracted_urls,
            }
            outbound_bytes = len(
                json.dumps(outbound_payload, separators=(",", ":"), ensure_ascii=False).encode(
                    "utf-8"
                )
            )
            outbound_endpoint: str | None = "/api/reputation/domain"
        else:
            rep_result = {
                "invoked": False,
                "latency_ms": 0.0,
                "score": 0,
                "domains_checked": [],
            }
            outbound_payload = None
            outbound_bytes = 0
            outbound_endpoint = None

        # Local SQLite allowlist check
        is_allowlisted, _ = storage.is_allowlisted(req.sender, extracted_domains)

        # Layer 4: Calibrated Decision Engine
        verdict = decision_engine.decide(
            rule_result=rule_raw,
            nlp_result=nlp_result,
            rep_result=rep_result,
            is_known_contact=req.is_known_contact,
            settings=settings,
            allowlisted=is_allowlisted,
        )

        # Strip internal metadata from Layer 1 result
        rule_public = {k: v for k, v in rule_raw.items() if not k.startswith("_")}
        total_latency_ms = round((time.perf_counter() - t_total_start) * 1000.0, 3)

        response_payload: dict[str, Any] = {
            "scan_id": None,
            "timestamp": timestamp,
            "channel": req.channel,
            "sender": req.sender,
            "text": req.text,
            "is_known_contact": req.is_known_contact,
            "final_score": verdict["final_score"],
            "risk_level": verdict["risk_level"],
            "action": verdict["action"],
            "summary_reasons": verdict["summary_reasons"],
            "allowlisted": verdict["allowlisted"],
            "otp_exception_triggered": verdict["otp_exception_triggered"],
            "contact_offset_applied": verdict["contact_offset_applied"],
            "total_latency_ms": total_latency_ms,
            "on_device_latency_ms": on_device_latency_ms,
            "popup": verdict["popup"],
            "layers": {
                "rule_engine": rule_public,
                "nlp_classifier": nlp_result,
                "reputation": rep_result,
            },
            "privacy_audit": {
                "message_text_transmitted": False,
                "sender_transmitted": False,
                "outbound_bytes": outbound_bytes,
                "outbound_endpoint": outbound_endpoint,
                "outbound_payload": outbound_payload,
                "local_only_fields": ["text", "sender", "channel", "is_known_contact"],
            },
        }

        if req.save_to_history:
            scan_id = storage.save_scan(response_payload)
            response_payload["scan_id"] = scan_id

        return response_payload

    # ------------------------------------------------------------------
    # Strict Privacy-By-Architecture Domain-Only Endpoint
    # ------------------------------------------------------------------
    @app.post("/api/reputation/domain")
    async def reputation_domain(req: ReputationDomainRequest) -> dict[str, Any]:
        """Accepts ONLY domains/urls/live_lookup; extra fields (text, sender, message) return HTTP 422."""
        res = await reputation_service.check_domains(
            domains=req.domains,
            urls=req.urls,
            live_lookup=req.live_lookup,
        )
        return {
            **res,
            "privacy_enforced": True,
            "accepted_fields": ["domains", "urls", "live_lookup"],
        }

    # ------------------------------------------------------------------
    # Datasets & Model Metrics
    # ------------------------------------------------------------------
    @app.get("/api/datasets/manifest")
    async def datasets_manifest() -> dict[str, Any]:
        data = _load_json_file(manifest_file)
        if data is None:
            return {
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "total_records": 0,
                "total_phishing_spam": 0,
                "total_ham": 0,
                "threat_domains_count": threat_intel.count,
                "sources": [],
            }
        # Summary without giant samples payload unless requested via /samples
        return {
            "generated_at": data.get("generated_at", ""),
            "total_records": data.get("total_records", 0),
            "total_phishing_spam": data.get("total_phishing_spam", 0),
            "total_ham": data.get("total_ham", 0),
            "threat_domains_count": data.get("threat_domains_count", threat_intel.count),
            "sources": data.get("sources", []),
        }

    @app.get("/api/datasets/samples")
    async def datasets_samples(
        source: str | None = Query(default=None),
        category: str | None = Query(default=None),
        label: str | None = Query(default=None),
        q: str | None = Query(default=None),
        limit: int = Query(default=40, ge=1, le=200),
    ) -> dict[str, Any]:
        parsed_label: int | None = None
        if label is not None and label.strip() != "":
            try:
                parsed_label = int(label)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail="label must be 0 or 1") from exc

        q_lower = q.strip().lower() if q and q.strip() else None
        matched: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        # 1. Start with curated samples from dataset_manifest.json
        manifest = _load_json_file(manifest_file)
        if manifest and isinstance(manifest.get("samples"), list):
            for s in manifest["samples"]:
                if _matches_sample_filters(s, source, category, parsed_label, q_lower):
                    sid = str(s.get("id") or s.get("text", "")[:40])
                    if sid not in seen_ids:
                        seen_ids.add(sid)
                        matched.append(s)

        # 2. Supplement dynamically from combined_dataset.jsonl when filters need more records
        total_matched = len(matched)
        if combined_file.exists() and (len(matched) < limit or source or category or parsed_label is not None or q_lower):
            try:
                with combined_file.open("r", encoding="utf-8") as fh:
                    for idx, line in enumerate(fh):
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            rec = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if not _matches_sample_filters(rec, source, category, parsed_label, q_lower):
                            continue
                        sid = str(rec.get("id") or f"jsonl_{idx}")
                        if sid in seen_ids:
                            continue
                        seen_ids.add(sid)
                        total_matched += 1
                        if len(matched) < limit:
                            matched.append(
                                {
                                    "id": sid,
                                    "source_id": rec.get("source_id", "unknown"),
                                    "source_name": rec.get("source_name", rec.get("source_id", "Dataset")),
                                    "language": rec.get("language", "tr"),
                                    "channel": rec.get("channel", "sms"),
                                    "sender": rec.get("sender", "+90 5XX XXX XX XX"),
                                    "text": rec.get("text", ""),
                                    "label": int(rec.get("label", 0)),
                                    "category": rec.get("category", "sms"),
                                    "is_known_contact": bool(rec.get("is_known_contact", False)),
                                }
                            )
            except Exception:
                pass

        return {
            "total": total_matched,
            "samples": matched[:limit],
        }

    @app.get("/api/model/metrics")
    async def model_metrics() -> dict[str, Any]:
        data = _load_json_file(metrics_file)
        if data is not None:
            return data
        return {
            "model_name": nlp_classifier.model_version,
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "dataset_total": 0,
            "train_size": 0,
            "val_size": 0,
            "test_size": 0,
            "avg_inference_ms": 0.5,
            "metrics": {
                "accuracy": 0.0,
                "precision": 0.0,
                "recall": 0.0,
                "f1": 0.0,
                "roc_auc": 0.0,
                "false_positive_rate": 0.0,
            },
            "per_source_metrics": [],
            "confusion_matrix": {"tn": 0, "fp": 0, "fn": 0, "tp": 0},
            "top_risk_features": [],
            "top_safe_features": [],
            "model_comparison": [],
        }

    # ------------------------------------------------------------------
    # History
    # ------------------------------------------------------------------
    @app.get("/api/history")
    async def list_history(
        limit: int = Query(default=50, ge=1, le=500),
        risk_level: str | None = Query(default=None),
        channel: str | None = Query(default=None),
    ) -> dict[str, Any]:
        total, items = storage.get_history(
            limit=limit,
            risk_level=risk_level or None,
            channel=channel or None,
        )
        return {"total": total, "items": items}

    @app.get("/api/history/{scan_id}")
    async def get_history_detail(scan_id: int) -> dict[str, Any]:
        record = storage.get_scan_by_id(scan_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"Scan {scan_id} not found")
        return record

    # ------------------------------------------------------------------
    # Feedback & Allowlist
    # ------------------------------------------------------------------
    @app.post("/api/feedback/safe")
    async def feedback_safe(req: FeedbackSafeRequest) -> dict[str, Any]:
        sender_val = (req.sender or "").strip()
        domain_val = (req.domain or "").strip()

        if req.scan_id is not None and not sender_val and not domain_val:
            scan = storage.get_scan_by_id(req.scan_id)
            if scan:
                sender_val = str(scan.get("sender") or "").strip()
                doms = (
                    scan.get("layers", {})
                    .get("rule_engine", {})
                    .get("extracted_domains", [])
                )
                if not sender_val and doms:
                    domain_val = str(doms[0])

        if not sender_val and not domain_val:
            raise HTTPException(
                status_code=422,
                detail="At least one of 'sender' or 'domain' (or a valid 'scan_id') must be provided",
            )

        entries: list[dict[str, Any]] = []
        if sender_val:
            entries.append(storage.add_allowlist("sender", sender_val, note=req.note))
        if domain_val:
            entries.append(storage.add_allowlist("domain", domain_val, note=req.note))

        scan_updated = False
        if req.scan_id is not None:
            scan_updated = storage.mark_scan_safe(req.scan_id, note=req.note)

        return {
            "status": "ok",
            "allowlist_entry": entries[0],
            "allowlist_entries": entries,
            "scan_updated": scan_updated,
        }

    @app.get("/api/allowlist")
    async def get_allowlist() -> dict[str, Any]:
        items = storage.list_allowlist()
        return {"total": len(items), "items": items}

    @app.delete("/api/allowlist/{entry_id}")
    async def delete_allowlist(entry_id: int) -> dict[str, Any]:
        deleted = storage.delete_allowlist(entry_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Allowlist entry {entry_id} not found")
        return {"status": "ok", "deleted_id": entry_id}

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    @app.get("/api/settings", response_model=SettingsSchema)
    async def get_settings() -> dict[str, Any]:
        return storage.get_settings()

    @app.put("/api/settings", response_model=SettingsSchema)
    async def put_settings(req: SettingsUpdateRequest) -> dict[str, Any]:
        updates = req.model_dump(exclude_none=True)
        current = storage.get_settings()
        new_susp = int(updates.get("suspicious_threshold", current["suspicious_threshold"]))
        new_high = int(updates.get("high_threshold", current["high_threshold"]))
        if new_susp >= new_high:
            raise HTTPException(
                status_code=422,
                detail="suspicious_threshold must be strictly less than high_threshold",
            )
        return storage.update_settings(updates)

    return app


app = create_app()
