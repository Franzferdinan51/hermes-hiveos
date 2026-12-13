"""Client + settings tests. No network: a fake opener serves canned JSON."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client  # noqa: E402


class FakeResponse:
    def __init__(self, payload):
        self._raw = json.dumps(payload).encode()

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeOpener:
    def __init__(self, payload):
        self.payload = payload
        self.requests = []

    def open(self, req, timeout=None):
        self.requests.append(req)
        return FakeResponse(self.payload)


@pytest.fixture(autouse=True)
def tmp_settings(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "settings.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    yield
    client._settings_cache = None


def make_client(payload):
    settings = client.default_settings()
    settings["api_token"] = "test-token-1234"
    return client.HiveClient(settings=settings, opener=FakeOpener(payload))


def test_missing_token_is_a_clear_error():
    c = client.HiveClient(settings=client.default_settings(),
                          opener=FakeOpener({}))
    with pytest.raises(client.HiveError, match="no Hive OS API token"):
        c.farms()


def test_auth_header_and_path():
    c = make_client({"data": [{"id": 1, "name": "farm-a"}]})
    out = c.farms()
    req = c._opener.requests[0]
    assert req.full_url.endswith("/farms")
    assert req.headers["Authorization"] == "Bearer test-token-1234"
    assert "Mozilla" in req.headers["User-agent"]  # Cloudflare needs a browser UA
    assert out["data"][0]["name"] == "farm-a"


def test_control_gate_blocks_until_enabled():
    c = make_client({})
    with pytest.raises(client.HiveError, match="control actions are disabled"):
        c.exec(1, 2, "echo hi")
    c.settings["allow_control"] = True
    c.exec(1, 2, "echo hi")
    body = json.loads(c._opener.requests[-1].data.decode())
    assert body == {"command": "exec", "data": {"cmd": "echo hi"}}


def test_settings_roundtrip_and_masking():
    client.save_settings({"api_token": "secret-token-abcd", "poll_seconds": 45})
    loaded = client.load_settings()
    assert loaded["api_token"] == "secret-token-abcd"
    assert loaded["poll_seconds"] == 45
    pub = client.public_settings(loaded)
    assert pub["api_token_set"] is True
    assert pub["api_token_tail"] == "abcd"
    assert "secret-token-abcd" not in json.dumps(pub)


def test_empty_token_keeps_existing_and_clear_removes():
    client.save_settings({"api_token": "keep-me-9999"})
    client.save_settings({"api_token": ""})
    assert client.load_settings()["api_token"] == "keep-me-9999"
    client.save_settings({"api_token": "__clear__"})
    assert client.load_settings()["api_token"] == ""


def test_env_token_wins():
    import os
    os.environ["HIVEOS_API_TOKEN"] = "env-token-7777"
    try:
        client._settings_cache = None
        assert client.load_settings()["api_token"] == "env-token-7777"
    finally:
        del os.environ["HIVEOS_API_TOKEN"]


def test_shape_worker_flags():
    worker = {
        "id": 7, "farm_id": 3, "name": "rig one",
        "stats": {"online": True, "problems": ["overload", "missed_unit"],
                  "overloaded": True, "gpus_online": 1, "gpus_offline": 2,
                  "power_draw": 250},
        "hashrates": [{"algo": "kawpow", "hash": 31.5, "unit": "MH"}],
    }
    shaped = client.shape_worker(worker)
    assert shaped["online"] is True
    assert shaped["problems"] == ["overload", "missed_unit"]
    assert shaped["gpus_offline"] == 2
    assert shaped["hashrates"][0]["algo"] == "kawpow"
