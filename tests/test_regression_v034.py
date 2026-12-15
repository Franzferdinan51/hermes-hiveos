"""Regression tests for v0.3.4 fixes."""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client  # noqa: E402


def test_settings_file_edit_is_picked_up(tmp_path, monkeypatch):
    p = tmp_path / "settings.json"
    p.write_text('{"poll_seconds": 31}')
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(p))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    assert client.load_settings()["poll_seconds"] == 31
    p.write_text('{"poll_seconds": 59}')
    os.utime(p, ns=(p.stat().st_atime_ns, p.stat().st_mtime_ns + 1_000_000_000))
    assert client.load_settings()["poll_seconds"] == 59


def test_env_token_change_is_picked_up(tmp_path, monkeypatch):
    p = tmp_path / "settings.json"
    p.write_text('{"poll_seconds": 30}')
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(p))
    monkeypatch.setenv("HIVEOS_API_TOKEN", "token-a")
    client._settings_cache = None
    assert client.load_settings()["api_token"] == "token-a"
    monkeypatch.setenv("HIVEOS_API_TOKEN", "token-b")
    assert client.load_settings()["api_token"] == "token-b"
