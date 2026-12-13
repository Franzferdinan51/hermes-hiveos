"""Agent tool tests with a stubbed HiveClient."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client, tools  # noqa: E402


class StubClient:
    payload = [{"id": 1, "name": "rig-a", "stats": {"online": True, "problems": []}},
               {"id": 2, "name": "rig-b", "stats": {"online": True, "problems": ["overload"]}},
               {"id": 3, "name": "rig-c", "stats": {"online": False}}]

    def workers(self, farm_id):
        return {"data": list(type(self).payload)}


def test_workers_tool_summary(monkeypatch):
    monkeypatch.setattr(client, "HiveClient", lambda *a, **k: StubClient())
    out = json.loads(tools.workers({"farm_id": 9}))
    assert [w["name"] for w in out["workers"]] == ["rig-a", "rig-b", "rig-c"]
    assert out["summary"]["online"] == 2
    assert out["summary"]["problems"] == 1
    assert out["summary"]["total"] == 3


def test_workers_tool_unexpected_shape_is_error_string(monkeypatch):
    class Bad:
        def workers(self, farm_id):
            return {"data": {"not": "a list"}}
    monkeypatch.setattr(client, "HiveClient", lambda *a, **k: Bad())
    out = tools.workers({"farm_id": 9})
    assert out.startswith("error:")
    assert "unexpected API response shape" in out
