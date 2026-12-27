"""O(1) local threat intelligence lookup against OpenPhish / URLHaus feeds."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

from app.config import THREAT_DOMAINS_PATH
from app.engine.rule_engine import TLD_EXTRACTOR


def _normalize_url_key(url: str) -> str:
    raw = (url or "").strip().lower()
    if raw.endswith("/"):
        raw = raw[:-1]
    return raw


class ThreatIntelIndex:
    """Fast O(1) in-memory index of known malicious domains and URLs with auto-reload."""

    def __init__(self, feed_path: Path | str = THREAT_DOMAINS_PATH) -> None:
        self.feed_path = Path(feed_path)
        self._lock = threading.RLock()
        self._domains: dict[str, str] = {}
        self._urls: dict[str, str] = {}
        self._loaded_mtime: float = 0.0
        self._last_check_ts: float = 0.0
        self.reload(force=True)

    @property
    def count(self) -> int:
        self.reload_if_needed()
        with self._lock:
            return len(self._domains)

    def reload_if_needed(self) -> None:
        now = time.monotonic()
        if now - self._last_check_ts < 2.0:
            return
        self._last_check_ts = now
        self.reload(force=False)

    def reload(self, force: bool = False) -> None:
        with self._lock:
            if not self.feed_path.exists():
                if force:
                    self._domains = {}
                    self._urls = {}
                return
            mtime = os.path.getmtime(self.feed_path)
            if not force and mtime == self._loaded_mtime:
                return

            try:
                raw = json.loads(self.feed_path.read_text(encoding="utf-8"))
            except Exception:
                return

            domains: dict[str, str] = {}
            urls: dict[str, str] = {}

            def add_entry(domain_val: str | None, url_val: str | None, source: str) -> None:
                if url_val:
                    u_norm = _normalize_url_key(url_val)
                    if u_norm:
                        urls[u_norm] = source
                    if not domain_val:
                        parsed = urlparse(u_norm if "://" in u_norm else f"https://{u_norm}")
                        domain_val = (parsed.hostname or "").lower().rstrip(".")
                if domain_val:
                    d_norm = domain_val.strip().lower().rstrip(".")
                    if d_norm.startswith("www."):
                        d_norm = d_norm[4:]
                    if d_norm:
                        domains[d_norm] = source

            if isinstance(raw, list):
                for item in raw:
                    if isinstance(item, str):
                        if "://" in item or "/" in item:
                            add_entry(None, item, "URLHaus / OpenPhish")
                        else:
                            add_entry(item, None, "URLHaus / OpenPhish")
                    elif isinstance(item, dict):
                        src = str(item.get("source") or "URLHaus / OpenPhish")
                        add_entry(item.get("domain"), item.get("url"), src)
            elif isinstance(raw, dict):
                default_src = str(raw.get("source") or "URLHaus / OpenPhish")
                if isinstance(raw.get("entries"), list):
                    for item in raw["entries"]:
                        if isinstance(item, dict):
                            add_entry(
                                item.get("domain"),
                                item.get("url"),
                                str(item.get("source") or default_src),
                            )
                        elif isinstance(item, str):
                            add_entry(item, None, default_src)
                if isinstance(raw.get("domains"), list):
                    for d in raw["domains"]:
                        if isinstance(d, str):
                            add_entry(d, None, default_src)
                        elif isinstance(d, dict):
                            add_entry(
                                d.get("domain"),
                                d.get("url"),
                                str(d.get("source") or default_src),
                            )
                elif isinstance(raw.get("domains"), dict):
                    for d, meta in raw["domains"].items():
                        src = (
                            str(meta.get("source") or default_src)
                            if isinstance(meta, dict)
                            else str(meta or default_src)
                        )
                        sample_u = meta.get("sample_url") if isinstance(meta, dict) else None
                        add_entry(d, sample_u, src)
                if isinstance(raw.get("urls"), list):
                    for u in raw["urls"]:
                        if isinstance(u, str):
                            add_entry(None, u, default_src)
                if isinstance(raw.get("sample_urls"), list):
                    for item in raw["sample_urls"]:
                        if isinstance(item, dict):
                            add_entry(
                                item.get("domain"),
                                item.get("url"),
                                str(item.get("source") or default_src),
                            )

            self._domains = domains
            self._urls = urls
            self._loaded_mtime = mtime

    def check(self, domain: str, url: str | None = None) -> tuple[bool, str | None]:
        """O(1) lookup by normalized URL, exact host, or registered domain."""
        self.reload_if_needed()
        with self._lock:
            if url:
                u_key = _normalize_url_key(url)
                if u_key in self._urls:
                    return True, self._urls[u_key]
                # Also match stripped scheme variant
                if u_key.startswith("https://"):
                    alt = "http://" + u_key[8:]
                    if alt in self._urls:
                        return True, self._urls[alt]

            d_clean = (domain or "").strip().lower().rstrip(".")
            if d_clean.startswith("www."):
                d_clean = d_clean[4:]
            if d_clean in self._domains:
                return True, self._domains[d_clean]

            ext = TLD_EXTRACTOR(d_clean)
            if ext.domain and ext.suffix:
                reg = f"{ext.domain}.{ext.suffix}".lower()
                if reg in self._domains:
                    return True, self._domains[reg]

        return False, None
