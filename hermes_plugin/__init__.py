"""hermes-hiveos plugin for Hermes Agent.

Registers Hive OS tools (farms, workers, stats, messages, and gated
control actions) plus a `/hiveos` slash command. The desktop half — a
sidebar page with a fleet dashboard and a settings tab — lives in
``desktop/plugin.js`` and talks to ``dashboard/plugin_api.py``.

Registration stays import-light and network-free: the Hive client is
only built when a tool or route actually runs.
"""

from __future__ import annotations

import logging

__all__ = ["register"]

logger = logging.getLogger(__name__)

TOOLSET = "hermes-hiveos"


def _hiveos_command(*args, **kwargs):
    """`/hiveos` slash command: fleet status at a glance."""
    text = ""
    for candidate in args:
        if isinstance(candidate, str):
            text = candidate
            break
        if isinstance(candidate, (list, tuple)):
            text = " ".join(str(x) for x in candidate)
            break
    text = (text or kwargs.get("args") or "").strip()

    from . import tools

    if not text or text == "status":
        return tools.status({})
    if text == "farms":
        return tools.farms({})
    if text == "summary":
        return tools.summary({})
    if text == "fs":
        return tools.flight_sheets_text({})
    return "usage: /hiveos [status|farms|summary|fs] — or open the Hive OS page in the sidebar"


def _sync_settings(ctx) -> None:
    """Seed settings from plugin config ONLY on first run (settings file
    absent). Afterwards the settings file is the single source of truth;
    config sync must never override dashboard choices and must never
    sync allow_control. Never raises."""
    try:
        cfg = None
        for getter in ("get_config", "config"):
            fn = getattr(ctx, getter, None)
            if callable(fn):
                try:
                    cfg = fn("hermes-hiveos")
                except TypeError:
                    cfg = fn()
                break
            if isinstance(fn, dict):
                cfg = fn
                break
        if not isinstance(cfg, dict):
            return
        entry = cfg.get("hermes-hiveos", cfg)
        if not isinstance(entry, dict):
            return
        from . import client

        if client.settings_path().exists():
            return
        updates = {}
        token = str(entry.get("api_token") or "").strip()
        if token:
            updates["api_token"] = token
        if entry.get("api_base"):
            updates["api_base"] = str(entry["api_base"])
        if entry.get("poll_seconds"):
            updates["poll_seconds"] = entry["poll_seconds"]
        # Never sync allow_control: the dashboard setting is authoritative.
        if updates:
            client.save_settings(updates)
    except Exception:  # noqa: BLE001 - config sync is best-effort
        logger.debug("hermes-hiveos: config sync skipped", exc_info=True)


def register(ctx) -> None:
    """Wire schemas to handlers and register the /hiveos command."""
    from . import schemas, tools

    for schema in schemas.ALL:
        ctx.register_tool(
            name=schema["name"],
            toolset=TOOLSET,
            schema=schema,
            handler=tools.HANDLERS[schema["name"]],
            description=schema["description"],
        )
    ctx.register_command(
        "hiveos", _hiveos_command,
        description="Hive OS plugin status and quick views",
        args_hint="[status|farms|summary|fs]")
    _sync_settings(ctx)
