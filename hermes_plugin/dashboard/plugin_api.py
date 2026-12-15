"""Backend routes for the hermes-hiveos desktop page, mounted by Hermes
at ``/api/plugins/hermes-hiveos/``.

The desktop plugin.js calls these via ctx.rest. Everything is a thin
wrapper over the plugin's HiveClient; stats routes carry a short TTL
cache so the dashboard's polling stays gentle on the API.
"""

# No ``from __future__ import annotations``: pydantic models must resolve
# their field types however this file is imported.
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

# This module may be loaded as a package submodule, as a top-level file
# by the host, or standalone in tests, so try each import shape.
try:
    from hermes_plugin import client as _client_mod  # noqa: E402
except Exception:  # pragma: no cover - host/standalone load shapes
    try:
        from .. import client as _client_mod  # noqa: E402
    except Exception:  # pragma: no cover
        import importlib.util as _ilu

        _spec = _ilu.spec_from_file_location(
            "hermes_hiveos_client",
            Path(__file__).resolve().parent.parent / "client.py")
        _mod = _ilu.module_from_spec(_spec)
        _spec.loader.exec_module(_mod)
        _client_mod = _mod

router = APIRouter()

# ---------------------------------------------------------------------------
# Short TTL cache for the read routes (dashboard polls; the API is shared)
# ---------------------------------------------------------------------------

_cache: dict = {}
_cache_lock = threading.Lock()


def _gen():
    fn = getattr(_client_mod, "get_settings_generation", None)
    return fn() if callable(fn) else 0


def _cache_get(name: str):
    name = f"{_gen()}:{name}"
    with _cache_lock:
        hit = _cache.get(name)
    if hit is None:
        return None
    ts, data = hit
    settings = _client_mod.load_settings()
    ttl = settings.get("poll_seconds") or 30
    if time.monotonic() - ts > float(ttl):
        return None
    return data


def _cache_put(name: str, data, generation=None) -> None:
    gen = _gen() if generation is None else generation
    if gen != _gen():
        return
    with _cache_lock:
        _cache[f"{gen}:{name}"] = (time.monotonic(), data)


def _cache_clear() -> None:
    with _cache_lock:
        _cache.clear()


def _client():
    return _client_mod.HiveClient()


def _call(fn):
    try:
        return fn(_client())
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        detail = str(exc)
        try:
            token = str(_client_mod.load_settings().get("api_token") or "")
        except Exception:
            token = ""
        if token:
            detail = detail.replace(token, "[REDACTED]")
        raise HTTPException(status_code=502, detail=detail)


def _expect_list(data):
    if not isinstance(data, list):
        raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list")
    return data


def _data(payload):
    if isinstance(payload, dict) and "data" in payload:
        return payload["data"]
    return payload


def _cached(name: str, fresh: int, fn):
    generation = _gen()
    if not fresh:
        hit = _cache_get(name)
        if hit is not None:
            return hit
    result = _call(fn)
    if generation == _gen():
        _cache_put(name, result, generation=generation)
    return result


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@router.get("/status")
def status() -> dict:
    s = _client_mod.public_settings()
    return {
        "configured": s["api_token_set"],
        "api_base": s["api_base"],
        "poll_seconds": s["poll_seconds"],
        "allow_control": s["allow_control"],
    }


@router.get("/farms")
def farms(fresh: int = 0) -> dict:
    def go(c):
        data = _data(c.farms())
        if isinstance(data, list):
            return {"farms": [_client_mod.shape_farm(f) for f in data
                              if isinstance(f, dict)]}
        raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list of farms")
    return _cached("farms", fresh, go)


@router.get("/farms/{farm_id}/workers")
def workers(farm_id: int, fresh: int = 0) -> dict:
    def go(c):
        data = _data(c.workers(farm_id))
        if isinstance(data, list):
            return {"workers": [_client_mod.shape_worker(w) for w in data
                                if isinstance(w, dict)]}
        raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list of workers")
    return _cached(f"workers:{farm_id}", fresh, go)


@router.get("/farms/{farm_id}/workers/{worker_id}")
def worker(farm_id: int, worker_id: int) -> dict:
    data = _call(lambda c: _data(c.worker(farm_id, worker_id)))
    if isinstance(data, dict):
        return {"worker": _client_mod.shape_worker(data)}
    raise HTTPException(status_code=502, detail="unexpected API response shape: expected a worker object")


@router.get("/flight-sheets")
def flight_sheets(fresh: int = 0) -> dict:
    def go(c):
        data = c.list_flight_sheets()
        if isinstance(data, list):
            return {"flight_sheets": data}
        raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list of flight sheets")
    return _cached("flight-sheets", fresh, go)


@router.get("/farms/{farm_id}/stats")
def farm_stats(farm_id: int, fresh: int = 0) -> dict:
    return _cached(f"stats:{farm_id}", fresh,
                   lambda c: {"stats": _data(c.farm_stats(farm_id))})


@router.get("/farms/{farm_id}/messages")
def messages(farm_id: int, fresh: int = 0) -> dict:
    def go(c):
        data = _data(c.messages(farm_id))
        if isinstance(data, list):
            return {"messages": [_client_mod.shape_message(m)
                                 for m in data
                                 if isinstance(m, dict)][:50]}
        raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list of messages")
    return _cached(f"messages:{farm_id}", fresh, go)


class SettingsBody(BaseModel):
    api_token: Optional[str] = None
    api_base: Optional[str] = None
    poll_seconds: Optional[int] = None
    allow_control: Optional[bool] = None


@router.get("/settings")
def get_settings() -> dict:
    return _client_mod.public_settings()


@router.post("/settings")
def post_settings(body: SettingsBody) -> dict:
    values = {k: v for k, v in body.model_dump().items() if v is not None}
    try:
        saved = _client_mod.save_settings(values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _cache_clear()
    return _client_mod.public_settings(saved)


@router.post("/test")
def test_connection() -> dict:
    """One live call against the API to prove the token works."""
    def go(c):
        data = _data(c.farms())
        if not isinstance(data, list):
            raise HTTPException(status_code=502, detail="unexpected API response shape: expected a list of farms")
        return {"ok": True, "farms": len(data)}
    return _call(go)


class ExecBody(BaseModel):
    cmd: str


class MinerBody(BaseModel):
    action: str


def _require_control_route() -> None:
    if not _client_mod.load_settings().get("allow_control"):
        raise HTTPException(
            status_code=403,
            detail="control actions are disabled — enable 'Allow control "
                   "actions' on the Hive OS page's Settings tab first")


class FlightSheetBody(BaseModel):
    fs_id: int


class SrbVersionBody(BaseModel):
    version: str


@router.post("/workers/{farm_id}/{worker_id}/flight-sheet")
def apply_flight_sheet(farm_id: int, worker_id: int, body: FlightSheetBody) -> dict:
    _require_control_route()
    result = _call(lambda c: c.apply_flight_sheet(farm_id, worker_id, body.fs_id))
    _cache_clear()
    return {"result": result}


@router.post("/flight-sheets/{fs_id}/srb-version")
def set_srb_version(fs_id: int, body: SrbVersionBody) -> dict:
    _require_control_route()
    result = _call(lambda c: c.set_srb_version(fs_id, body.version))
    _cache_clear()
    return {"result": result}


@router.post("/farms/{farm_id}/workers/{worker_id}/exec")
def exec_cmd(farm_id: int, worker_id: int, body: ExecBody) -> dict:
    _require_control_route()
    result = _call(lambda c: c.exec(farm_id, worker_id, body.cmd))
    return {"result": result}


@router.post("/farms/{farm_id}/workers/{worker_id}/miner")
def miner(farm_id: int, worker_id: int, body: MinerBody) -> dict:
    _require_control_route()
    result = _call(lambda c: c.miner(farm_id, worker_id, body.action))
    return {"result": result}


@router.post("/farms/{farm_id}/workers/{worker_id}/reboot")
def reboot(farm_id: int, worker_id: int) -> dict:
    _require_control_route()
    result = _call(lambda c: c.reboot(farm_id, worker_id))
    return {"result": result}
