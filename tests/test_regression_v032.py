"""Regression tests for v0.3.2 fixes."""

import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client  # noqa: E402
from hermes_plugin.dashboard import plugin_api  # noqa: E402


class StubClient:
    def exec(self, *a, **k):
        return {"queued": True}

    def miner(self, *a, **k):
        return {"queued": True}

    def reboot(self, *a, **k):
        return {"queued": True}


def test_control_routes_return_403_when_disabled(monkeypatch):
    plugin_api._client = lambda: StubClient()
    monkeypatch.setattr(client, "load_settings", lambda: {"allow_control": False})
    with pytest.raises(HTTPException) as exc:
        plugin_api.exec_cmd(1, 2, plugin_api.ExecBody(cmd="uptime"))
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        plugin_api.miner(1, 2, plugin_api.MinerBody(action="restart"))
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        plugin_api.reboot(1, 2)
    assert exc.value.status_code == 403


def test_shape_worker_tolerates_non_dict_versions():
    shaped = client.shape_worker({"id": 1, "name": "w", "versions": ["bogus"]})
    assert shaped["version"] is None
    assert shaped["kernel"] is None


def test_apply_flight_sheet_invalid_id_raises_hive_error():
    c = client.HiveClient(settings={"api_token": "t", "allow_control": True})
    with pytest.raises(client.HiveError):
        c.apply_flight_sheet(1, 2, "not-an-int")
