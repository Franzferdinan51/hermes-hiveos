"""Hive OS API client + plugin settings for the hermes-hiveos plugin.

Stdlib only. The client talks to the Hive OS API v2 with a personal API
token the user creates in their own Hive OS account settings. Nothing
here knows anything about any particular user's fleet: farms, workers
and stats all come from the API at runtime.

Settings live in a small JSON file under the Hermes home
(``<hermes_home>/hiveos-plugin/settings.json``, mode 0600):

    {
      "api_token": "...",          // or set HIVEOS_API_TOKEN instead
      "api_base": "https://api2.hiveos.farm/api/v2",
      "poll_seconds": 30,
      "allow_control": false       // gates exec / miner / reboot tools
    }

The token is never returned to the dashboard frontend; the settings
route reports only whether one is set (and its last 4 characters).
"""

from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

DEFAULT_API_BASE = "https://api2.hiveos.farm/api/v2"

# The Hive OS API sits behind Cloudflare, which rejects the default
# Python user-agent with a 403 HTML page. A browser UA is required.
_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

_lock = threading.Lock()
_settings_cache: Optional[dict] = None


# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------

def hermes_home() -> Path:
    """Best-effort Hermes home: host helper, env, then ~/.hermes."""
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except Exception:
        pass
    env = os.environ.get("HERMES_HOME")
    if env:
        return Path(env)
    return Path.home() / ".hermes"


def settings_path() -> Path:
    override = os.environ.get("HIVEOS_PLUGIN_SETTINGS")
    if override:
        return Path(override)
    return hermes_home() / "hiveos-plugin" / "settings.json"


def default_settings() -> dict:
    return {
        "api_token": "",
        "api_base": DEFAULT_API_BASE,
        "poll_seconds": 30,
        "allow_control": False,
    }


def load_settings() -> dict:
    global _settings_cache
    with _lock:
        if _settings_cache is not None:
            return dict(_settings_cache)
    data = default_settings()
    try:
        raw = json.loads(settings_path().read_text())
        if isinstance(raw, dict):
            for key in data:
                if key in raw:
                    data[key] = raw[key]
    except Exception:
        pass
    env_token = os.environ.get("HIVEOS_API_TOKEN", "").strip()
    if env_token:
        data["api_token"] = env_token
    with _lock:
        _settings_cache = dict(data)
    return data


def save_settings(values: dict) -> dict:
    """Merge + persist settings. An empty api_token keeps the stored one;
    the literal string "__clear__" removes it."""
    global _settings_cache
    current = load_settings()
    for key in ("api_base", "poll_seconds", "allow_control"):
        if key in values and values[key] is not None:
            current[key] = values[key]
    if "api_token" in values and values["api_token"] is not None:
        token = str(values["api_token"])
        if token == "__clear__":
            current["api_token"] = ""
        elif token.strip():
            current["api_token"] = token.strip()
    current["api_base"] = str(current.get("api_base") or DEFAULT_API_BASE).rstrip("/")
    try:
        current["poll_seconds"] = max(5, min(600, int(current.get("poll_seconds") or 30)))
    except Exception:
        current["poll_seconds"] = 30
    current["allow_control"] = bool(current.get("allow_control"))
    path = settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(current, indent=2))
    try:
        path.chmod(0o600)
    except Exception:
        pass
    with _lock:
        _settings_cache = dict(current)
    return current


def public_settings(settings: Optional[dict] = None) -> dict:
    """Settings as the frontend may see them: token masked to set + tail."""
    s = settings or load_settings()
    token = str(s.get("api_token") or "")
    return {
        "api_token_set": bool(token),
        "api_token_tail": token[-4:] if len(token) >= 4 else "",
        "api_base": s.get("api_base") or DEFAULT_API_BASE,
        "poll_seconds": s.get("poll_seconds", 30),
        "allow_control": bool(s.get("allow_control")),
    }


# --------------------------------------------------------------------------
# API client
# --------------------------------------------------------------------------

class HiveError(RuntimeError):
    pass


class HiveClient:
    def __init__(self, settings: Optional[dict] = None, opener=None):
        self.settings = settings or load_settings()
        self._opener = opener or urllib.request.build_opener(_NoRedirect())

    # -- transport ------------------------------------------------------
    def _call(self, method: str, path: str, body: Optional[dict] = None) -> Any:
        token = str(self.settings.get("api_token") or "").strip()
        if not token:
            raise HiveError(
                "no Hive OS API token configured — add one on the Hive OS "
                "page's Settings tab (Hive OS account settings > "
                "Authentication tokens) or set HIVEOS_API_TOKEN")
        base = str(self.settings.get("api_base") or DEFAULT_API_BASE).rstrip("/")
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            base + path,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {token}",
                "User-Agent": _USER_AGENT,
                "Content-Type": "application/json",
            },
        )
        try:
            with self._opener.open(req, timeout=30) as resp:
                raw = resp.read().decode() or "{}"
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode(errors="replace")[:300]
            except Exception:
                pass
            if exc.code == 401:
                raise HiveError(
                    "Hive OS rejected the API token (401) — it may have "
                    "been rotated or revoked; create a fresh token in your "
                    "Hive OS account settings and update the plugin settings")
            if exc.code == 403 and "<html" in detail.lower():
                raise HiveError(
                    "Hive OS API returned a Cloudflare 403 — usually "
                    "transient; try again in a moment")
            raise HiveError(f"Hive OS API error: HTTP {exc.code} {detail}".strip())
        except urllib.error.URLError as exc:
            raise HiveError(f"could not reach the Hive OS API: {exc.reason}")
        try:
            return json.loads(raw)
        except Exception:
            raise HiveError("Hive OS API returned a non-JSON response")

    # -- reads ----------------------------------------------------------
    def farms(self) -> Any:
        return self._call("GET", "/farms")

    def workers(self, farm_id) -> Any:
        return self._call("GET", f"/farms/{farm_id}/workers")

    def worker(self, farm_id, worker_id) -> Any:
        return self._call("GET", f"/farms/{farm_id}/workers/{worker_id}")

    def farm_stats(self, farm_id) -> Any:
        return self._call("GET", f"/farms/{farm_id}/stats")

    def messages(self, farm_id) -> Any:
        return self._call("GET", f"/farms/{farm_id}/workers/messages?with_payload=1")

    # -- control (gated by the allow_control setting) --------------------
    def _require_control(self) -> None:
        if not self.settings.get("allow_control"):
            raise HiveError(
                "control actions are disabled — enable 'Allow control "
                "actions' on the Hive OS page's Settings tab first")

    def command(self, farm_id, worker_id, command: str, data: Optional[dict] = None) -> Any:
        self._require_control()
        body: dict = {"command": command}
        if data:
            body["data"] = data
        return self._call("POST", f"/farms/{farm_id}/workers/{worker_id}/command", body)

    def exec(self, farm_id, worker_id, cmd: str) -> Any:
        return self.command(farm_id, worker_id, "exec", {"cmd": cmd})

    def miner(self, farm_id, worker_id, action: str) -> Any:
        if action not in ("start", "stop", "restart"):
            raise HiveError(f"unknown miner action: {action}")
        return self.command(farm_id, worker_id, "miner", {"action": action})

    def reboot(self, farm_id, worker_id) -> Any:
        return self.command(farm_id, worker_id, "reboot")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# --------------------------------------------------------------------------
# Shaping helpers — one place that knows the payload layout, used by the
# tools and the dashboard API so both show the same picture.
# --------------------------------------------------------------------------

def shape_worker(worker: dict) -> dict:
    """Compact, stable view of one worker for tools and the dashboard."""
    stats = worker.get("stats") or {}
    gpus = worker.get("gpus") or worker.get("gpu_info") or []
    hashrates = []
    for entry in worker.get("hashrates") or []:
        if isinstance(entry, dict):
            hashrates.append({
                "algo": entry.get("algo"),
                "hash": entry.get("hash"),
                "unit": entry.get("unit") or entry.get("hash_unit"),
            })
    return {
        "id": worker.get("id"),
        "farm_id": worker.get("farm_id"),
        "name": worker.get("name"),
        "online": bool(stats.get("online", worker.get("online"))),
        "problems": list(stats.get("problems") or []),
        "overloaded": bool(stats.get("overloaded")),
        "overheated": bool(stats.get("overheated")),
        "gpus_online": stats.get("gpus_online"),
        "gpus_offline": stats.get("gpus_offline"),
        "gpus_overheated": stats.get("gpus_overheated"),
        "power_draw": stats.get("power_draw"),
        "invalid_shares": bool(stats.get("invalid")),
        "low_accept_rate": bool(stats.get("low_asr")),
        "miner_start_time": stats.get("miner_start_time"),
        "stats_time": stats.get("stats_time"),
        "hashrates": hashrates,
        "gpu_models": [
            g.get("model") or g.get("name") for g in gpus if isinstance(g, dict)
        ],
    }


def shape_farm(farm: dict) -> dict:
    return {
        "id": farm.get("id"),
        "name": farm.get("name"),
        "workers_count": farm.get("workers_count"),
        "money": farm.get("money"),
    }
