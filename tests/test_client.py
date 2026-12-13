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
    assert "api_token_tail" not in pub
    assert "abcd" not in json.dumps(pub)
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


def test_shape_worker_gpus_from_gpus_field():
    worker = {"id": 1, "stats": {"online": True},
              "gpus": [{"name": "GPU A", "model": "RTX 3080", "temp": 61,
                        "fan": 80, "power": 220},
                       {"name": "GPU B", "temperature": 55, "fan_speed": 50,
                        "power_draw": 180},
                       "junk", 42]}
    shaped = client.shape_worker(worker)
    assert shaped["gpus"][0] == {"name": "GPU A", "model": "RTX 3080",
                                  "temp": 61, "fan": 80, "power": 220}
    assert shaped["gpus"][1]["temp"] == 55
    assert shaped["gpus"][1]["fan"] == 50
    assert shaped["gpus"][1]["power"] == 180
    assert len(shaped["gpus"]) == 2


def test_shape_worker_gpus_from_gpu_info_and_defensive():
    worker = {"id": 2, "gpu_info": [{"model": "RX 6800", "temp": 70}]}
    assert client.shape_worker(worker)["gpus"][0]["model"] == "RX 6800"
    bad = {"id": 3, "gpus": "nope", "gpu_info": {"x": 1}}
    assert client.shape_worker(bad)["gpus"] == []
    assert client.shape_worker({})["gpus"] == []


def test_validate_api_base_rejects_exfiltration_hosts():
    for bad in ("http://api2.hiveos.farm/api/v2",
                "https://evil.example.com/api",
                "https://user:pass@api2.hiveos.farm/api",
                "https://api2.hiveos.farm/api?x=1",
                "https://api2.hiveos.farm/api#frag"):
        with pytest.raises(ValueError):
            client.validate_api_base(bad)
    assert client.validate_api_base(client.DEFAULT_API_BASE) == client.DEFAULT_API_BASE


def test_validate_api_base_custom_opt_in(monkeypatch):
    with pytest.raises(ValueError):
        client.validate_api_base("https://staging.example.com/api")
    monkeypatch.setenv("HIVEOS_ALLOW_CUSTOM_API_BASE", "1")
    assert client.validate_api_base("https://staging.example.com/api") == "https://staging.example.com/api"
    # credentials still rejected even with opt-in
    with pytest.raises(ValueError):
        client.validate_api_base("https://u:p@staging.example.com/api")


def test_save_settings_rejects_bad_base_and_bumps_generation():
    gen0 = client.get_settings_generation()
    with pytest.raises(ValueError):
        client.save_settings({"api_base": "https://evil.example.com"})
    assert client.get_settings_generation() == gen0
    client.save_settings({"poll_seconds": 31})
    assert client.get_settings_generation() == gen0 + 1


def test_settings_file_permissions(tmp_path):
    path = tmp_path / "sub" / "settings.json"
    import os
    os.environ["HIVEOS_PLUGIN_SETTINGS"] = str(path)
    client._settings_cache = None
    client.save_settings({"api_token": "perm-token-1234"})
    assert oct(path.stat().st_mode)[-3:] == "600"
    assert oct(path.parent.stat().st_mode)[-3:] == "700"


def test_http_error_body_never_surfaced_and_token_redacted():
    import io
    import urllib.error

    class BoomOpener:
        def open(self, req, timeout=None):
            body = b"upstream secret body test-token-1234"
            raise urllib.error.HTTPError(req.full_url, 500, "Boom", hdrs=None,
                                         fp=io.BytesIO(body))
    settings = client.default_settings()
    settings["api_token"] = "test-token-1234"
    c = client.HiveClient(settings=settings, opener=BoomOpener())
    with pytest.raises(client.HiveError) as ei:
        c.farms()
    msg = str(ei.value)
    assert "secret body" not in msg
    assert "test-token-1234" not in msg
    assert "500" in msg
