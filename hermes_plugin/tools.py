"""Tool handlers for the hermes-hiveos Hermes plugin.

Every handler is a thin wrapper over client.HiveClient and returns a
string (JSON for structured results). Handlers never raise into the
agent loop: errors come back as ``error: ...`` text the model can
relay to the user.
"""

from __future__ import annotations

import json

from . import client as _client_mod


def _redact(text) -> str:
    try:
        token = str(_client_mod.load_settings().get("api_token") or "")
    except Exception:
        token = ""
    return str(text).replace(token, "[REDACTED]") if token else str(text)


def _run(fn) -> str:
    try:
        result = fn(_client_mod.HiveClient())
        return _redact(json.dumps(result, indent=2, default=str))
    except Exception as exc:  # noqa: BLE001 - surface as tool text
        return f"error: {_redact(exc)}"


class _ShapeError(RuntimeError):
    pass


def _expect_list(data, what="items"):
    if not isinstance(data, list):
        raise _ShapeError(f"unexpected API response shape: expected a list of {what}")
    return data


def _data(payload):
    if isinstance(payload, dict) and "data" in payload:
        return payload["data"]
    return payload


def status(args) -> str:
    try:
        s = _client_mod.public_settings()
        return json.dumps({
            "api_token_configured": s["api_token_set"],
            "api_base": s["api_base"],
            "poll_seconds": s["poll_seconds"],
            "control_actions_enabled": s["allow_control"],
        }, indent=2)
    except Exception as exc:  # noqa: BLE001
        return f"error: {_redact(exc)}"


def farms(args) -> str:
    def go(c):
        data = _data(c.farms())
        _expect_list(data, "farms")
        return [_client_mod.shape_farm(f) for f in data if isinstance(f, dict)]
    return _run(go)


def workers(args) -> str:
    farm_id = args.get("farm_id")

    def go(c):
        data = _data(c.workers(farm_id))
        _expect_list(data, "workers")
        shaped = [_client_mod.shape_worker(w) for w in data if isinstance(w, dict)]
        rollup = _client_mod.summarize_workers(shaped)
        rollup["online_count"] = rollup["online"]
        rollup["problems"] = rollup["with_problems"]
        rollup["problem_count"] = rollup["with_problems"]
        return {"workers": shaped, "summary": rollup}
    return _run(go)


def worker(args) -> str:
    def go(c):
        data = _data(c.worker(args.get("farm_id"), args.get("worker_id")))
        return _client_mod.shape_worker(data) if isinstance(data, dict) else data
    return _run(go)


def summary(args) -> str:
    def go(c):
        farms_data = _data(c.farms())
        _expect_list(farms_data, "farms")
        entries = []
        for f in farms_data:
            if not isinstance(f, dict):
                continue
            entry = {"farm": _client_mod.shape_farm(f), "workers": []}
            try:
                wdata = _data(c.workers(f.get("id")))
                _expect_list(wdata, "workers")
                entry["workers"] = wdata
            except Exception as exc:  # noqa: BLE001 - per-farm isolation
                entry["error"] = str(exc)
            entries.append(entry)
        return _client_mod.build_summary(entries)
    return _run(go)


def farm_stats(args) -> str:
    return _run(lambda c: _client_mod.shape_farm_stats(
        _data(c.farm_stats(args.get("farm_id")))))


def messages(args) -> str:
    def go(c):
        data = _data(c.messages(args.get("farm_id")))
        _expect_list(data, "messages")
        return [_client_mod.shape_message(m)
                for m in data if isinstance(m, dict)][:50]
    return _run(go)


def exec_cmd(args) -> str:
    return _run(lambda c: c.exec(args.get("farm_id"), args.get("worker_id"),
                                 str(args.get("cmd") or "")))


def miner(args) -> str:
    return _run(lambda c: c.miner(args.get("farm_id"), args.get("worker_id"),
                                  str(args.get("action") or "")))


def reboot(args) -> str:
    return _run(lambda c: c.reboot(args.get("farm_id"), args.get("worker_id")))


HANDLERS = {
    "hiveos_status": status,
    "hiveos_farms": farms,
    "hiveos_workers": workers,
    "hiveos_worker": worker,
    "hiveos_farm_stats": farm_stats,
    "hiveos_summary": summary,
    "hiveos_messages": messages,
    "hiveos_exec": exec_cmd,
    "hiveos_miner": miner,
    "hiveos_reboot": reboot,
}
