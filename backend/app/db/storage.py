"""SQLite storage layer for scans, allowlist, domain reputation cache, and settings."""

from __future__ import annotations

import json
import re
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.config import DB_PATH, DEFAULT_SETTINGS, DOMAIN_CACHE_TTL_SECONDS


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_sender(sender: str) -> str:
    raw = (sender or "").strip()
    if not raw:
        return ""
    # Normalize phone numbers by collapsing whitespace/hyphens/parentheses
    digits_only = re.sub(r"[\s\-().]+", "", raw)
    if re.fullmatch(r"\+?\d{7,15}", digits_only):
        return digits_only
    return raw.casefold()


def _normalize_domain(domain: str) -> str:
    d = (domain or "").strip().lower()
    if d.startswith(("http://", "https://")):
        d = re.sub(r"^https?://", "", d)
    d = d.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    d = d.split(":", 1)[0].rstrip(".")
    if d.startswith("www."):
        d = d[4:]
    return d


class Storage:
    """Thread-safe local SQLite storage for SaveMS."""

    def __init__(self, db_path: Path | str = DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS scans (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    channel TEXT NOT NULL,
                    sender TEXT NOT NULL,
                    text TEXT NOT NULL,
                    is_known_contact INTEGER NOT NULL,
                    final_score INTEGER NOT NULL,
                    risk_level TEXT NOT NULL,
                    action TEXT NOT NULL,
                    allowlisted INTEGER NOT NULL DEFAULT 0,
                    otp_exception_triggered INTEGER NOT NULL DEFAULT 0,
                    on_device_latency_ms REAL NOT NULL,
                    total_latency_ms REAL NOT NULL,
                    full_result_json TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_scans_timestamp ON scans(timestamp DESC);
                CREATE INDEX IF NOT EXISTS idx_scans_risk_level ON scans(risk_level);
                CREATE INDEX IF NOT EXISTS idx_scans_channel ON scans(channel);

                CREATE TABLE IF NOT EXISTS allowlist (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entry_type TEXT NOT NULL CHECK(entry_type IN ('sender', 'domain')),
                    value TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    UNIQUE(entry_type, value)
                );

                CREATE TABLE IF NOT EXISTS domain_cache (
                    domain TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    cached_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )
            for key, value in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                    (key, value),
                )

    def is_ready(self) -> bool:
        try:
            with self._lock, self._connect() as conn:
                conn.execute("SELECT 1").fetchone()
            return True
        except Exception:
            return False

    # ------------------------------------------------------------------
    # Scans / History
    # ------------------------------------------------------------------
    def save_scan(self, result: dict[str, Any]) -> int:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO scans (
                    timestamp, channel, sender, text, is_known_contact,
                    final_score, risk_level, action, allowlisted,
                    otp_exception_triggered, on_device_latency_ms,
                    total_latency_ms, full_result_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    result["timestamp"],
                    result["channel"],
                    result["sender"],
                    result["text"],
                    1 if result["is_known_contact"] else 0,
                    int(result["final_score"]),
                    result["risk_level"],
                    result["action"],
                    1 if result.get("allowlisted") else 0,
                    1 if result.get("otp_exception_triggered") else 0,
                    float(result["on_device_latency_ms"]),
                    float(result["total_latency_ms"]),
                    "{}",
                ),
            )
            scan_id = int(cur.lastrowid)
            stored = dict(result)
            stored["scan_id"] = scan_id
            conn.execute(
                "UPDATE scans SET full_result_json = ? WHERE id = ?",
                (json.dumps(stored, ensure_ascii=False), scan_id),
            )
            return scan_id

    def get_history(
        self,
        limit: int = 50,
        risk_level: str | None = None,
        channel: str | None = None,
    ) -> tuple[int, list[dict[str, Any]]]:
        clauses: list[str] = []
        params: list[Any] = []
        if risk_level:
            clauses.append("risk_level = ?")
            params.append(risk_level)
        if channel:
            clauses.append("channel = ?")
            params.append(channel)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(int(limit), 500))

        with self._lock, self._connect() as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM scans {where_sql}",
                params,
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            rows = conn.execute(
                f"""
                SELECT id, timestamp, channel, sender, text, is_known_contact,
                       final_score, risk_level, action, allowlisted,
                       otp_exception_triggered, on_device_latency_ms,
                       total_latency_ms, full_result_json
                FROM scans
                {where_sql}
                ORDER BY id DESC
                LIMIT ?
                """,
                [*params, safe_limit],
            ).fetchall()

        items: list[dict[str, Any]] = []
        for row in rows:
            summary_reasons: list[str] = []
            try:
                parsed = json.loads(row["full_result_json"])
                summary_reasons = parsed.get("summary_reasons", [])
            except Exception:
                summary_reasons = []
            items.append(
                {
                    "id": row["id"],
                    "scan_id": row["id"],
                    "timestamp": row["timestamp"],
                    "channel": row["channel"],
                    "sender": row["sender"],
                    "text": row["text"],
                    "is_known_contact": bool(row["is_known_contact"]),
                    "final_score": row["final_score"],
                    "risk_level": row["risk_level"],
                    "action": row["action"],
                    "allowlisted": bool(row["allowlisted"]),
                    "otp_exception_triggered": bool(row["otp_exception_triggered"]),
                    "on_device_latency_ms": row["on_device_latency_ms"],
                    "total_latency_ms": row["total_latency_ms"],
                    "summary_reasons": summary_reasons,
                }
            )
        return total, items

    def get_scan_by_id(self, scan_id: int) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT full_result_json FROM scans WHERE id = ?",
                (scan_id,),
            ).fetchone()
        if not row:
            return None
        return json.loads(row["full_result_json"])

    def mark_scan_safe(self, scan_id: int, note: str = "") -> bool:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT full_result_json FROM scans WHERE id = ?",
                (scan_id,),
            ).fetchone()
            if not row:
                return False
            data = json.loads(row["full_result_json"])
            data["allowlisted"] = True
            data["risk_level"] = "safe"
            data["action"] = "silent"
            data["final_score"] = min(int(data.get("final_score", 0)), 12)
            reasons = list(data.get("summary_reasons", []))
            label = "Kullanıcı tarafından güvenli işaretlendi"
            if label not in reasons:
                reasons.insert(0, label)
            data["summary_reasons"] = reasons
            if isinstance(data.get("popup"), dict):
                data["popup"]["visible"] = False
                data["popup"]["severity"] = "safe"
                data["popup"]["title"] = f"GÜVENLİ (%{data['final_score']})"
            if note:
                data["feedback_note"] = note

            conn.execute(
                """
                UPDATE scans
                SET allowlisted = 1,
                    risk_level = 'safe',
                    action = 'silent',
                    final_score = ?,
                    full_result_json = ?
                WHERE id = ?
                """,
                (data["final_score"], json.dumps(data, ensure_ascii=False), scan_id),
            )
            return True

    # ------------------------------------------------------------------
    # Allowlist
    # ------------------------------------------------------------------
    def add_allowlist(
        self, entry_type: str, value: str, note: str = ""
    ) -> dict[str, Any]:
        if entry_type not in ("sender", "domain"):
            raise ValueError("entry_type must be 'sender' or 'domain'")
        clean_val = (
            _normalize_domain(value)
            if entry_type == "domain"
            else value.strip()
        )
        if not clean_val:
            raise ValueError("Allowlist value cannot be empty")
        now = _utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO allowlist (entry_type, value, note, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(entry_type, value)
                DO UPDATE SET note = excluded.note
                """,
                (entry_type, clean_val, note or "", now),
            )
            row = conn.execute(
                "SELECT id, entry_type, value, note, created_at FROM allowlist WHERE entry_type = ? AND value = ?",
                (entry_type, clean_val),
            ).fetchone()
        return dict(row)

    def list_allowlist(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, entry_type, value, note, created_at FROM allowlist ORDER BY id DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def delete_allowlist(self, entry_id: int) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM allowlist WHERE id = ?", (entry_id,))
            return cur.rowcount > 0

    def is_allowlisted(
        self, sender: str | None, domains: list[str]
    ) -> tuple[bool, list[str]]:
        norm_sender = _normalize_sender(sender or "")
        norm_domains = {_normalize_domain(d) for d in domains if d}
        matched: list[str] = []

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT entry_type, value FROM allowlist"
            ).fetchall()

        for row in rows:
            etype = row["entry_type"]
            val = row["value"]
            if etype == "sender" and norm_sender:
                if _normalize_sender(val) == norm_sender:
                    matched.append(f"sender:{val}")
            elif etype == "domain" and norm_domains:
                norm_val = _normalize_domain(val)
                for d in norm_domains:
                    if d == norm_val or d.endswith("." + norm_val):
                        matched.append(f"domain:{val}")
                        break

        return bool(matched), matched

    # ------------------------------------------------------------------
    # Domain Reputation Cache (SQLite, 24h TTL)
    # ------------------------------------------------------------------
    def get_domain_cache(
        self, domain: str, ttl_seconds: int = DOMAIN_CACHE_TTL_SECONDS
    ) -> dict[str, Any] | None:
        key = _normalize_domain(domain)
        if not key:
            return None
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload_json, cached_at FROM domain_cache WHERE domain = ?",
                (key,),
            ).fetchone()
        if not row:
            return None
        try:
            cached_dt = datetime.fromisoformat(row["cached_at"])
            if cached_dt.tzinfo is None:
                cached_dt = cached_dt.replace(tzinfo=timezone.utc)
            age_s = (datetime.now(timezone.utc) - cached_dt).total_seconds()
            if age_s > ttl_seconds:
                return None
            return json.loads(row["payload_json"])
        except Exception:
            return None

    def set_domain_cache(self, domain: str, payload: dict[str, Any]) -> None:
        key = _normalize_domain(domain)
        if not key:
            return
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO domain_cache (domain, payload_json, cached_at)
                VALUES (?, ?, ?)
                ON CONFLICT(domain)
                DO UPDATE SET payload_json = excluded.payload_json,
                              cached_at = excluded.cached_at
                """,
                (key, json.dumps(payload, ensure_ascii=False), _utc_now_iso()),
            )

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    def get_settings(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        raw = dict(DEFAULT_SETTINGS)
        for r in rows:
            raw[r["key"]] = r["value"]
        return {
            "suspicious_threshold": int(raw["suspicious_threshold"]),
            "high_threshold": int(raw["high_threshold"]),
            "contact_trust_offset": int(raw["contact_trust_offset"]),
            "enable_live_reputation": str(raw["enable_live_reputation"]).lower()
            in ("true", "1", "yes"),
            "auto_dismiss_ms": int(raw["auto_dismiss_ms"]),
        }

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        allowed = set(DEFAULT_SETTINGS.keys())
        with self._lock, self._connect() as conn:
            for k, v in updates.items():
                if k not in allowed or v is None:
                    continue
                str_val = "true" if v is True else "false" if v is False else str(v)
                conn.execute(
                    """
                    INSERT INTO settings (key, value)
                    VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    (k, str_val),
                )
        return self.get_settings()
