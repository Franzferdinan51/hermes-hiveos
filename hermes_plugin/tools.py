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


def _resolve_worker_id(c, farm_id, worker):
    """Worker argument is a name or an id (int or numeric string)."""
    if worker is None or (isinstance(worker, str) and not worker.strip()):
        raise _client_mod.HiveError("worker is required (name or id)")
    if isinstance(worker, bool):
        raise _client_mod.HiveError("worker is required (name or id)")
    if isinstance(worker, int):
        return worker
    text = str(worker).strip()
    if text.isdigit():
        return int(text)
    data = _data(c.workers(farm_id))
    _expect_list(data, "workers")
    for w in data:
        if isinstance(w, dict) and w.get("name") == text:
            return w.get("id")
    for w in data:
        if isinstance(w, dict) and str(w.get("name") or "").lower() == text.lower():
            return w.get("id")
    raise _client_mod.HiveError(f"worker not found on farm {farm_id}: {text}")


def flight_sheets(args) -> str:
    return _run(lambda c: c.list_flight_sheets())


def apply_flight_sheet(args) -> str:
    def go(c):
        worker_arg = args.get("worker")
        if worker_arg is None:
            worker_arg = args.get("worker_id")
        worker_id = _resolve_worker_id(c, args.get("farm_id"), worker_arg)
        return c.apply_flight_sheet(args.get("farm_id"), worker_id,
                                     args.get("fs_id"))
    return _run(go)


def flight_sheets_text(args=None) -> str:
    """Compact one-line-per-sheet view for the /hiveos fs subcommand."""
    def go(c):
        sheets = c.list_flight_sheets()
        if not isinstance(sheets, list) or not sheets:
            return "no flight sheets"
        lines = []
        for s in sheets:
            if not isinstance(s, dict):
                continue
            name = s.get("name") or f"Sheet {s.get('id')}"
            parts = []
            for item in s.get("items") or []:
                if not isinstance(item, dict):
                    continue
                parts.append(" · ".join(str(x) for x in (
                    item.get("coin"), item.get("miner"), item.get("version") or "—")
                    if x is not None))
            wc = s.get("workers_count")
            lines.append(
                f"{name} (#{s.get('id')}) — {', '.join(parts) if parts else '—'}"
                f" — used by {wc if wc is not None else 0} worker(s)")
        return "\n".join(lines) or "no flight sheets"
    try:
        return _redact(go(_client_mod.HiveClient()))
    except Exception as exc:  # noqa: BLE001 - surface as tool text
        return f"error: {_redact(exc)}"


def set_srb_version(args) -> str:
    return _run(lambda c: c.set_srb_version(args.get("fs_id"),
                                             str(args.get("version") or "")))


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
    "hiveos_flight_sheets": flight_sheets,
    "hiveos_apply_flight_sheet": apply_flight_sheet,
    "hiveos_set_srb_version": set_srb_version,
    "hiveos_exec": exec_cmd,
    "hiveos_miner": miner,
    "hiveos_reboot": reboot,
}
