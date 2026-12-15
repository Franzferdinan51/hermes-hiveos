"""Regression tests for v0.3.3 fixes."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client  # noqa: E402


def test_settings_cache_follows_settings_path(tmp_path, monkeypatch):
    a = tmp_path / "a.json"
    b = tmp_path / "b.json"
    a.write_text('{"api_token": "token-a", "poll_seconds": 61}')
    b.write_text('{"api_token": "token-b", "poll_seconds": 62}')
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(a))
    client._settings_cache = None
    assert client.load_settings()["api_token"] == "token-a"
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(b))
    loaded = client.load_settings()
    assert loaded["api_token"] == "token-b"
    assert loaded["poll_seconds"] == 62


def test_shape_worker_tolerates_non_dict_stats():
    shaped = client.shape_worker({"id": 1, "stats": ["bad"], "miners_summary": "bad"})
    assert shaped["online"] is False
    assert shaped["hashrates"] == []


def test_set_srb_version_rejects_non_list_items():
    class Stub(client.HiveClient):
        def _require_control(self):
            return None

        def _get_flight_sheet_raw(self, fs_id):
            return {"id": fs_id, "items": {"not": "a list"}}

    c = Stub(settings={"api_token": "t", "allow_control": True})
    with pytest.raises(client.HiveError):
        c.set_srb_version(1, "3.9.6")
