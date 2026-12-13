"""Dashboard API tests with a stubbed Hive client (no network, no FastAPI
TestClient dependency — routes are plain functions)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client  # noqa: E402
from hermes_plugin.dashboard import plugin_api  # noqa: E402


class StubClient:
    def farms(self):
        return {"data": [{"id": 1, "name": "farm-a", "workers_count": 2}]}

    def workers(self, farm_id):
        return {"data": [{
            "id": 9, "farm_id": farm_id, "name": "rig one",
            "stats": {"online": True, "problems": ["overload"],
                      "gpus_online": 3, "power_draw": 300},
        }]}

    def farm_stats(self, farm_id):
        return {"data": {"workers_online": 1}}


def setup_function(monkeypatch=None):
    client._settings_cache = None
    plugin_api._cache_clear()
    plugin_api._client = lambda: StubClient()


def teardown_function():
    plugin_api._client = lambda: client.HiveClient()


def test_status_unconfigured(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    out = plugin_api.status()
    assert out["configured"] is False


def test_farms_and_workers_shaped():
    out = plugin_api.farms()
    assert out["farms"][0]["name"] == "farm-a"
    w = plugin_api.workers(1)
    assert w["workers"][0]["problems"] == ["overload"]
    assert w["workers"][0]["gpus_online"] == 3


def test_settings_route_masks_token(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    client._settings_cache = None
    body = plugin_api.SettingsBody(api_token="route-token-5555", poll_seconds=60)
    saved = plugin_api.post_settings(body)
    assert saved["api_token_set"] is True
    assert "api_token_tail" not in saved
    assert "5555" not in str(saved)
    assert "route-token-5555" not in str(saved)
    got = plugin_api.get_settings()
    assert got["poll_seconds"] == 60


def _counting_stub():
    class Counting:
        calls = {"farms": 0, "workers": 0, "messages": 0}
        payload = "ok"
        def farms(self):
            type(self).calls["farms"] += 1
            return {"data": [{"id": 1, "name": "farm-a"}]} if type(self).payload == "ok" else {"data": {"x": 1}}
        def workers(self, farm_id):
            type(self).calls["workers"] += 1
            return {"data": []} if type(self).payload == "ok" else {"data": 42}
        def messages(self, farm_id):
            type(self).calls["messages"] += 1
            return {"data": [{"id": 1, "type": "info", "title": "hi"}]}
    return Counting


def test_messages_route_cached(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    plugin_api._cache_clear()
    Stub = _counting_stub()
    plugin_api._client = lambda: Stub()
    try:
        assert plugin_api.messages(1)["messages"][0]["title"] == "hi"
        assert plugin_api.messages(1)["messages"][0]["title"] == "hi"
        assert Stub.calls["messages"] == 1
        plugin_api.messages(1, fresh=1)
        assert Stub.calls["messages"] == 2
    finally:
        plugin_api._client = lambda: client.HiveClient()


def test_settings_generation_invalidates_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    plugin_api._cache_clear()
    Stub = _counting_stub()
    plugin_api._client = lambda: Stub()
    try:
        plugin_api.farms()
        plugin_api.farms()
        assert Stub.calls["farms"] == 1
        client.save_settings({"poll_seconds": 33})
        plugin_api.farms()
        assert Stub.calls["farms"] == 2
    finally:
        plugin_api._client = lambda: client.HiveClient()


def test_unexpected_shape_farams_and_workers(tmp_path, monkeypatch):
    import pytest as _pytest
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    plugin_api._cache_clear()
    Stub = _counting_stub()
    Stub.payload = "bad"
    plugin_api._client = lambda: Stub()
    try:
        with _pytest.raises(Exception) as ei:
            plugin_api.farms()
        assert "unexpected API response shape" in str(ei.value.detail)
        with _pytest.raises(Exception) as ei2:
            plugin_api.workers(1)
        assert "unexpected API response shape" in str(ei2.value.detail)
    finally:
        plugin_api._client = lambda: client.HiveClient()


def test_post_settings_bad_api_base_400(tmp_path, monkeypatch):
    import pytest as _pytest
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    body = plugin_api.SettingsBody(api_base="https://evil.example.com/x")
    with _pytest.raises(Exception) as ei:
        plugin_api.post_settings(body)
    assert ei.value.status_code == 400
