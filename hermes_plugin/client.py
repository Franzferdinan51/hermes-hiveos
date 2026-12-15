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
route reports only whether one is set.
"""

from __future__ import annotations

import copy
import json
import os
import re
import threading
import urllib.error
import urllib.parse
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
_settings_cache_path: Optional[Path] = None
_settings_cache_sig: Optional[tuple] = None
_settings_generation = 0


def _settings_sig(path: Path, env_token: str) -> tuple:
    try:
        st = path.stat()
        mtime, size = st.st_mtime_ns, st.st_size
    except OSError:
        mtime, size = None, None
    return (str(path), mtime, size, env_token)


def get_settings_generation() -> int:
    with _lock:
        return _settings_generation


def validate_api_base(value) -> str:
    """Validate an API base URL so the bearer token can never be sent to
    an arbitrary host. https only, no credentials/query/fragment, and the
    host must be api2.hiveos.farm unless HIVEOS_ALLOW_CUSTOM_API_BASE=1."""
    raw = str(value or DEFAULT_API_BASE).strip()
    if not raw:
        raw = DEFAULT_API_BASE
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme != "https":
        raise ValueError("api_base must use https")
    if parsed.username or parsed.password:
        raise ValueError("api_base must not contain credentials")
    if parsed.query:
        raise ValueError("api_base must not contain a query string")
    if parsed.fragment:
        raise ValueError("api_base must not contain a fragment")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("api_base must contain a host")
    if host != "api2.hiveos.farm" and os.environ.get("HIVEOS_ALLOW_CUSTOM_API_BASE") != "1":
        raise ValueError(
            "api_base host must be api2.hiveos.farm (set "
            "HIVEOS_ALLOW_CUSTOM_API_BASE=1 only for a trusted custom endpoint)")
    return raw.rstrip("/")


def redact_token(text, token) -> str:
    text = str(text)
    if token:
        text = text.replace(str(token), "[REDACTED]")
    return text


# --------------------------------------------------------------------------
# Settings
# --------------------------------------------------------------------------

def hermes_home() -> Path:
    """Hermes home: HERMES_HOME env if set, else host helper, else ~/.hermes."""
    env = os.environ.get("HERMES_HOME")
    if env:
        return Path(env)
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except Exception:
        pass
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
    global _settings_cache, _settings_cache_path, _settings_cache_sig
    path = settings_path()
    env_token = os.environ.get("HIVEOS_API_TOKEN", "").strip()
    sig = _settings_sig(path, env_token)
    with _lock:
        if (_settings_cache is not None and _settings_cache_path == path
                and _settings_cache_sig == sig):
            return dict(_settings_cache)
        data = default_settings()
        try:
            raw = json.loads(path.read_text())
            if isinstance(raw, dict):
                for key in data:
                    if key in raw:
                        data[key] = raw[key]
        except Exception:
            pass
        if env_token:
            data["api_token"] = env_token
        _settings_cache = dict(data)
        _settings_cache_path = path
        _settings_cache_sig = sig
        return dict(data)


def save_settings(values: dict) -> dict:
    """Merge + persist settings. An empty api_token keeps the stored one;
    the literal string "__clear__" removes it."""
    global _settings_cache, _settings_cache_path, _settings_cache_sig, _settings_generation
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
    current["api_base"] = validate_api_base(current.get("api_base"))
    try:
        current["poll_seconds"] = max(5, min(600, int(current.get("poll_seconds") or 30)))
    except Exception:
        current["poll_seconds"] = 30
    current["allow_control"] = bool(current.get("allow_control"))
    path = settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    payload = json.dumps(current, indent=2)
    # mkstemp creates the temp file 0600 in the same directory; write it,
    # then atomically replace. Permission failures raise to the caller.
    import tempfile

    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=".settings.json.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(payload)
        os.replace(tmp_path, path)
        os.chmod(path, 0o600)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise
    with _lock:
        _settings_cache = dict(current)
        _settings_cache_path = path
        env_token = os.environ.get("HIVEOS_API_TOKEN", "").strip()
        _settings_cache_sig = _settings_sig(path, env_token)
        _settings_generation += 1
    return current


def public_settings(settings: Optional[dict] = None) -> dict:
    """Settings as the frontend may see them: token masked to set only."""
    s = settings or load_settings()
    token = str(s.get("api_token") or "")
    return {
        "api_token_set": bool(token),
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
        try:
            base = validate_api_base(self.settings.get("api_base"))
        except ValueError as exc:
            raise HiveError(redact_token(str(exc), token)) from None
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
            if exc.code == 422:
                # A version pin Hive does not package is rejected as
                # {"errors": {"ver": ["The selected ver is invalid."]}}.
                # Detect that shape only; the raw body is never surfaced.
                try:
                    parsed = json.loads(detail)
                except Exception:
                    parsed = None
                errors = parsed.get("errors") if isinstance(parsed, dict) else None
                if isinstance(errors, dict) and errors.get("ver"):
                    raise HiveError(
                        "Hive OS rejected the miner version (422): Hive "
                        "does not offer that build for the built-in miner")
            raise HiveError(redact_token(
                f"Hive OS API error: HTTP {exc.code}", token))
        except urllib.error.URLError as exc:
            raise HiveError(redact_token(
                f"could not reach the Hive OS API: {exc.reason}", token))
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

    def patch(self, path: str, body: Optional[dict] = None) -> Any:
        return self._call("PATCH", path, body)

    def flight_sheets(self, farm_id) -> Any:
        return self._call("GET", f"/farms/{farm_id}/fs")

    def flight_sheet(self, fs_id) -> Any:
        return self._call("GET", f"/fs/{fs_id}")

    def list_flight_sheets(self) -> list:
        farms_data = _unwrap(self.farms())
        if not isinstance(farms_data, list) or not farms_data:
            return []
        first = farms_data[0]
        farm_id = first.get("id") if isinstance(first, dict) else None
        if farm_id is None:
            return []
        data = _unwrap(self.flight_sheets(farm_id))
        if not isinstance(data, list):
            raise HiveError("unexpected API response shape: expected a list of flight sheets")
        shaped = [shape_flight_sheet(s) for s in data if isinstance(s, dict)]
        shaped.sort(key=lambda s: (-(s.get("workers_count") or 0),
                                   s.get("id") if s.get("id") is not None else 0))
        return shaped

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

    def apply_flight_sheet(self, farm_id, worker_id, fs_id) -> dict:
        self._require_control()
        try:
            fs_id_int = int(fs_id)
        except (TypeError, ValueError):
            raise HiveError(f"invalid flight sheet id: {fs_id!r}") from None
        self.patch(f"/farms/{farm_id}/workers/{worker_id}",
                   {"fs_id": fs_id_int})
        raw = _unwrap(self.worker(farm_id, worker_id))
        verified = False
        if isinstance(raw, dict):
            current = _worker_flight_sheet_id(raw)
            try:
                verified = current is not None and int(current) == fs_id_int
            except (TypeError, ValueError):
                verified = False
        return {"ok": True, "farm_id": farm_id, "worker_id": worker_id,
                "fs_id": fs_id_int, "verified": bool(verified)}

    def _get_flight_sheet_raw(self, fs_id):
        """Read one sheet: account-level GET, falling back to the verified
        farm-scoped read path when the account-level one 404s."""
        try:
            return _unwrap(self.flight_sheet(fs_id))
        except HiveError as exc:
            if "404" not in str(exc):
                raise
        farms_data = _unwrap(self.farms())
        if isinstance(farms_data, list):
            for f in farms_data:
                if isinstance(f, dict) and f.get("id") is not None:
                    return _unwrap(self._call(
                        "GET", f"/farms/{f.get('id')}/fs/{fs_id}"))
        raise HiveError(f"flight sheet not found: {fs_id}")

    def set_srb_version(self, fs_id, version) -> dict:
        self._require_control()
        version = str(version or "").strip()
        if not version:
            raise HiveError("version is required")
        if not re.fullmatch(r"[0-9][0-9A-Za-z.\-]*", version):
            raise HiveError("version must look like a version number, e.g. 3.9.6")
        sheet = self._get_flight_sheet_raw(fs_id)
        if not isinstance(sheet, dict):
            raise HiveError("unexpected API response shape: expected a flight sheet object")
        items = copy.deepcopy(sheet.get("items") or [])
        if not isinstance(items, list):
            raise HiveError("unexpected API response shape: flight sheet items is not a list")
        targeted = []  # (index, kind) kind is "custom" or "builtin"
        skipped = 0
        before_versions = []
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                skipped += 1
                continue
            mc = item.get("miner_config")
            if not isinstance(mc, dict):
                mc = {}
            install_url = mc.get("install_url")
            if install_url and "srbminer_custom-" in str(install_url):
                before_versions.append(_item_version(item))
                old = _custom_version_from_url(str(install_url))
                if old:
                    mc["install_url"] = str(install_url).replace(old, version)
                else:
                    mc["install_url"] = re.sub(
                        r"srbminer_custom-[^/]+",
                        f"srbminer_custom-{version}", str(install_url))
                item["miner_config"] = mc
                targeted.append((idx, "custom"))
            elif not install_url and "srbminer" in str(item.get("miner") or ""):
                before_versions.append(_item_version(item))
                mc["ver"] = version
                item["miner_config"] = mc
                item["miner_alt"] = "ver. " + version
                targeted.append((idx, "builtin"))
            else:
                skipped += 1
        if not targeted:
            raise HiveError("no SRBMiner item on this flight sheet")
        self.patch(f"/fs/{fs_id}", {"items": items})
        after = self._get_flight_sheet_raw(fs_id)
        after_items = after.get("items") or [] if isinstance(after, dict) else []
        after_versions = []
        verified = True
        for idx, kind in targeted:
            item = after_items[idx] if idx < len(after_items) else {}
            if not isinstance(item, dict):
                item = {}
            after_versions.append(_item_version(item))
            if kind == "custom":
                mc = item.get("miner_config") or {}
                url = str(mc.get("install_url") or "") if isinstance(mc, dict) else ""
                if url.count(version) < 2:
                    verified = False
            else:
                mc = item.get("miner_config") or {}
                ver = mc.get("ver") if isinstance(mc, dict) else None
                if ver != version:
                    verified = False
        return {"fs_id": fs_id, "version": version,
                "items_changed": len(targeted), "skipped": skipped,
                "verified": bool(verified),
                "before_versions": before_versions,
                "after_versions": after_versions}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# --------------------------------------------------------------------------
# Shaping helpers — one place that knows the payload layout, used by the
# tools and the dashboard API so both show the same picture.
# --------------------------------------------------------------------------

def _unwrap(payload):
    if isinstance(payload, dict) and "data" in payload:
        return payload["data"]
    return payload


def _custom_version_from_url(url):
    if not url:
        return None
    m = re.search(r"/download/([^/]+)/", str(url))
    return m.group(1) if m else None


def _item_version(item: dict):
    mc = item.get("miner_config")
    if not isinstance(mc, dict):
        mc = {}
    if item.get("miner") == "custom":
        return _custom_version_from_url(mc.get("install_url"))
    return mc.get("ver")


def _item_pool(item: dict):
    mc = item.get("miner_config")
    if not isinstance(mc, dict):
        mc = {}
    url = mc.get("url")
    if url and url != "%URL%":
        return url
    if item.get("pool"):
        return item.get("pool")
    urls = item.get("pool_urls")
    if isinstance(urls, list) and urls:
        first = urls[0]
        if isinstance(first, dict):
            return first.get("url") or first.get("str") or first
        return first
    return None


def shape_flight_sheet(sheet: dict) -> dict:
    """Compact view of one flight sheet for tools and the dashboard."""
    if not isinstance(sheet, dict):
        sheet = {}
    items = []
    for item in sheet.get("items") or []:
        if not isinstance(item, dict):
            continue
        items.append({
            "coin": item.get("coin"),
            "miner": item.get("miner"),
            "miner_alt": item.get("miner_alt"),
            "version": _item_version(item),
            "pool": _item_pool(item),
        })
    return {
        "id": sheet.get("id"),
        "name": sheet.get("name"),
        "workers_count": sheet.get("workers_count"),
        "items": items,
    }


def _worker_flight_sheet_id(worker: dict):
    fs = worker.get("flight_sheet")
    if isinstance(fs, dict) and fs.get("id") is not None:
        return fs.get("id")
    if worker.get("fs_id") is not None:
        return worker.get("fs_id")
    return worker.get("flight_sheet_id")


def _worker_flight_sheet_label(worker: dict):
    fs = worker.get("flight_sheet")
    if not isinstance(fs, dict):
        return None
    parts = []
    for item in fs.get("items") or []:
        if not isinstance(item, dict):
            continue
        coin, miner = item.get("coin"), item.get("miner")
        if coin and miner:
            parts.append(f"{coin} · {miner}")
        elif coin or miner:
            parts.append(str(coin or miner))
    return ", ".join(parts) if parts else None


def shape_worker(worker: dict) -> dict:
    """Compact, stable view of one worker for tools and the dashboard."""
    stats = worker.get("stats")
    if not isinstance(stats, dict):
        stats = {}

    # Hashrates: the API reports them under miners_summary.hashrates with
    # raw H/s values (there is no top-level "hashrates" field and no unit;
    # the top-level key exists in fixtures only). A dual-mining entry
    # carries a second algo in dhash/dalgo.
    hashrates = []
    summary = worker.get("miners_summary") or {}
    if not isinstance(summary, dict):
        summary = {}
    for entry in summary.get("hashrates") or []:
        if not isinstance(entry, dict):
            continue
        if entry.get("hash") is not None:
            hashrates.append({
                "algo": entry.get("algo"),
                "coin": entry.get("coin"),
                "hash": entry.get("hash"),
                "unit": "H",
                "shares": entry.get("shares"),
            })
        if entry.get("dhash") is not None and entry.get("dalgo"):
            hashrates.append({
                "algo": entry.get("dalgo"),
                "coin": entry.get("dcoin"),
                "hash": entry.get("dhash"),
                "unit": "H",
                "shares": entry.get("dshares"),
                "dual": True,
            })

    # The miner's own per-device hash lists (raw H/s): hashes are
    # per-GPU, dhashes per mining unit (e.g. per CPU thread).
    miner_stats = []
    mstats = worker.get("miners_stats") or {}
    if isinstance(mstats, dict):
        for entry in mstats.get("hashrates") or []:
            if not isinstance(entry, dict):
                continue
            miner_stats.append({
                "miner": entry.get("miner"),
                "algo": entry.get("algo"),
                "coin": entry.get("coin"),
                "hashes": entry.get("hashes"),
                "dalgo": entry.get("dalgo"),
                "dhashes": entry.get("dhashes"),
                "unit": "H",
            })
    if not hashrates:
        for entry in worker.get("hashrates") or []:
            if isinstance(entry, dict):
                hashrates.append({
                    "algo": entry.get("algo"),
                    "hash": entry.get("hash"),
                    "unit": entry.get("unit") or entry.get("hash_unit"),
                })

    # GPU rows: identity (model) lives in gpu_info, live readings
    # (temp/fan/power/hash) in gpu_stats. Merge on bus_id, fall back to
    # position. A raw "gpus" list, when present, is the identity base.
    info_rows = []
    raw_gpus = worker.get("gpus")
    if not isinstance(raw_gpus, list) or not any(isinstance(g, dict) for g in raw_gpus):
        alt = worker.get("gpu_info")
        if isinstance(alt, list) and any(isinstance(g, dict) for g in alt):
            raw_gpus = alt
    if isinstance(raw_gpus, list):
        info_rows = [g for g in raw_gpus if isinstance(g, dict)]
    stat_rows = [g for g in (worker.get("gpu_stats") or []) if isinstance(g, dict)]
    stat_by_bus = {g.get("bus_id"): g for g in stat_rows if g.get("bus_id")}
    gpu_rows = []
    for i, g in enumerate(info_rows):
        live = stat_by_bus.get(g.get("bus_id")) or (stat_rows[i] if i < len(stat_rows) else {})
        row = {
            "name": g.get("name"),
            "model": g.get("model") or g.get("name"),
            "temp": live.get("temp", g.get("temp", g.get("temperature"))),
            "fan": live.get("fan", g.get("fan", g.get("fan_speed"))),
            "power": live.get("power", g.get("power", g.get("power_draw"))),
        }
        if live.get("hash") is not None:
            row["hash"] = live.get("hash")
        gpu_rows.append(row)
    if not gpu_rows:
        for g in stat_rows:
            row = {
                "name": g.get("name"),
                "model": g.get("model") or g.get("name"),
                "temp": g.get("temp"),
                "fan": g.get("fan"),
                "power": g.get("power"),
            }
            if g.get("hash") is not None:
                row["hash"] = g.get("hash")
            gpu_rows.append(row)

    versions = worker.get("versions")
    if not isinstance(versions, dict):
        versions = {}
    summary0 = {}
    for entry in summary.get("hashrates") or []:
        if isinstance(entry, dict):
            summary0 = entry
            break

    return {
        "gpus": gpu_rows,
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
        "miner": summary0.get("miner"),
        "miner_version": summary0.get("ver"),
        "flight_sheet_id": _worker_flight_sheet_id(worker),
        "flight_sheet_label": _worker_flight_sheet_label(worker),
        "version": versions.get("hive"),
        "kernel": versions.get("kernel"),
        "hashrates": hashrates,
        "miner_stats": miner_stats,
        "gpu_models": [
            g.get("model") or g.get("name") for g in info_rows if isinstance(g, dict)
        ],
    }


def shape_farm_stats(data: dict) -> dict:
    """Shape a farm-stats payload: hashrate totals by algo and by coin
    (raw H/s — the API names the value 'hashrate'; the plugin exposes it
    as 'hash' with unit 'H' like everywhere else) plus the raw device
    stats block."""
    if not isinstance(data, dict):
        return {"hashrates": [], "hashrates_by_coin": [], "stats": {}}
    by_algo = [{
        "algo": e.get("algo"),
        "hash": e.get("hashrate"),
        "unit": "H",
    } for e in data.get("hashrates") or [] if isinstance(e, dict)]
    by_coin = [{
        "coin": e.get("coin"),
        "algo": e.get("algo"),
        "hash": e.get("hashrate"),
        "unit": "H",
    } for e in data.get("hashrates_by_coin") or [] if isinstance(e, dict)]
    return {
        "hashrates": by_algo,
        "hashrates_by_coin": by_coin,
        "stats": data.get("stats") or {},
    }


def shape_message(message: dict) -> dict:
    """Compact view of one worker message, shared by tools + dashboard."""
    keep = ("id", "worker_id", "worker_name", "type", "time", "title",
            "payload", "command", "cmd_id")
    row = {k: message.get(k) for k in keep if k in message}
    wobj = message.get("worker")
    if isinstance(wobj, dict):
        # The API nests the worker as an object; keep only id/name so
        # consumers can attribute the message to its rig.
        row["worker"] = {"id": wobj.get("id"), "name": wobj.get("name")}
    return row


def summarize_workers(shaped: list) -> dict:
    """Roll up shaped workers: counts, power, hashrate totals by algo."""
    hashrates = {}
    for w in shaped:
        for h in w.get("hashrates") or []:
            if not isinstance(h, dict) or h.get("hash") is None:
                continue
            key = (h.get("algo"), h.get("unit") or "H")
            hashrates[key] = hashrates.get(key, 0) + (h.get("hash") or 0)
    return {
        "total": len(shaped),
        "online": sum(1 for w in shaped if w.get("online")),
        "with_problems": sum(1 for w in shaped if w.get("problems")),
        "gpus_online": sum(w.get("gpus_online") or 0 for w in shaped),
        "gpus_offline": sum(w.get("gpus_offline") or 0 for w in shaped),
        "power_draw_w": sum(w.get("power_draw") or 0 for w in shaped),
        "hashrates": [
            {"algo": algo, "hash": total, "unit": unit}
            for (algo, unit), total in sorted(
                hashrates.items(), key=lambda kv: (kv[0][0] or "", kv[0][1]))
        ],
    }


def build_summary(farms: list) -> dict:
    """Fleet summary for agents: per-farm worker digests + fleet totals.

    `farms` is a list of {"farm": shaped farm, "workers": [raw worker],
    "error": optional str} as assembled by the caller from the API.
    """
    farm_rows = []
    all_shaped = []
    for entry in farms:
        farm = entry.get("farm") or {}
        shaped = [shape_worker(w) for w in entry.get("workers") or []
                  if isinstance(w, dict)]
        all_shaped.extend(shaped)
        row = {
            "id": farm.get("id"),
            "name": farm.get("name"),
            "summary": summarize_workers(shaped),
            "workers": [{
                "id": w.get("id"),
                "name": w.get("name"),
                "online": w.get("online"),
                "problems": w.get("problems"),
                "gpus_online": w.get("gpus_online"),
                "gpus_offline": w.get("gpus_offline"),
                "power_draw": w.get("power_draw"),
                "hashrates": w.get("hashrates"),
                "miner": w.get("miner"),
                "miner_version": w.get("miner_version"),
                "max_gpu_temp_c": max(
                    (g.get("temp") for g in w.get("gpus") or []
                     if g.get("temp") is not None), default=None),
            } for w in shaped],
        }
        if entry.get("error"):
            row["error"] = entry["error"]
        farm_rows.append(row)
    return {
        "farms": farm_rows,
        "totals": summarize_workers(all_shaped),
        "hashrate_basis": "raw H/s as reported by the Hive API "
                          "(the API provides no unit field)",
    }


def shape_farm(farm: dict) -> dict:
    return {
        "id": farm.get("id"),
        "name": farm.get("name"),
        "workers_count": farm.get("workers_count"),
        "money": farm.get("money"),
    }
