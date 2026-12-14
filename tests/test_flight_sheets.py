"""Flight-sheet tests: shaping, apply, SRBMiner version, dashboard routes.

No network: a stateful fake opener serves canned JSON and applies PATCHes
to in-memory state, like the real API would.
"""

import copy
import io
import json
import sys
import urllib.error
import urllib.parse
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from hermes_plugin import client, tools  # noqa: E402
from hermes_plugin.dashboard import plugin_api  # noqa: E402

SRB_URL_OLD = ("https://github.com/doktor83/SRBMiner-Multi/releases/"
               "download/2.6.5/srbminer_custom-2.6.5.tar.gz")


class FakeResponse:
    def __init__(self, raw):
        self._raw = raw if isinstance(raw, bytes) else json.dumps(raw).encode()

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class StatefulHive:
    def __init__(self, sheets=None, workers=None, reject_versions=(),
                 account_get_404=False):
        self.sheets = {s["id"]: copy.deepcopy(s) for s in sheets or []}
        self.workers = workers or {}
        self.reject_versions = set(reject_versions)
        self.account_get_404 = account_get_404
        self.requests = []

    def open(self, req, timeout=None):
        path = urllib.parse.urlparse(req.full_url).path
        if path.startswith("/api/v2"):
            path = path[len("/api/v2"):]
        body = json.loads(req.data.decode()) if req.data else None
        self.requests.append((req.method, path, body))
        parts = [p for p in path.split("/") if p]

        if req.method == "GET" and path == "/farms":
            return FakeResponse({"data": [{"id": 11, "name": "farm-a"}]})
        if req.method == "GET" and len(parts) == 3 and parts[0] == "farms" \
                and parts[2] == "fs":
            return FakeResponse({"data": list(self.sheets.values())})
        if len(parts) == 4 and parts[0] == "farms" and parts[2] == "fs" \
                and req.method == "GET":
            return FakeResponse(copy.deepcopy(self.sheets[int(parts[3])]))
        if len(parts) == 2 and parts[0] == "fs":
            fs_id = int(parts[1])
            if req.method == "GET":
                if self.account_get_404:
                    raise urllib.error.HTTPError(
                        req.full_url, 404, "Not Found", hdrs=None,
                        fp=io.BytesIO(b'{"message": "not found"}'))
                return FakeResponse(copy.deepcopy(self.sheets[fs_id]))
            if req.method == "PATCH":
                for item in body.get("items") or []:
                    mc = item.get("miner_config") or {}
                    if item.get("miner") != "custom" and mc.get("ver") in self.reject_versions:
                        err_body = json.dumps(
                            {"errors": {"ver": ["The selected ver is invalid."]}}
                        ).encode()
                        raise urllib.error.HTTPError(
                            req.full_url, 422, "Unprocessable Entity",
                            hdrs=None, fp=io.BytesIO(err_body))
                self.sheets[fs_id]["items"] = copy.deepcopy(body.get("items"))
                return FakeResponse(b"")
        if len(parts) == 4 and parts[0] == "farms" and parts[2] == "workers":
            key = (int(parts[1]), int(parts[3]))
            if req.method == "PATCH":
                sheet = self.sheets[body["fs_id"]]
                self.workers[key]["flight_sheet"] = {
                    "id": sheet["id"],
                    "items": [{"coin": i.get("coin"), "wal_id": i.get("wal_id"),
                               "miner": i.get("miner"),
                               "miner_alt": i.get("miner_alt")}
                              for i in sheet.get("items") or []],
                }
                return FakeResponse({})
            if req.method == "GET":
                return FakeResponse(copy.deepcopy(self.workers[key]))
        raise AssertionError(f"unexpected request {req.method} {path}")

    def sent(self, method):
        return [r for r in self.requests if r[0] == method]


@pytest.fixture(autouse=True)
def tmp_settings(tmp_path, monkeypatch):
    monkeypatch.setenv("HIVEOS_PLUGIN_SETTINGS", str(tmp_path / "settings.json"))
    monkeypatch.delenv("HIVEOS_API_TOKEN", raising=False)
    client._settings_cache = None
    plugin_api._cache_clear()
    yield
    client._settings_cache = None
    plugin_api._cache_clear()


def make_client(opener, allow_control=True):
    settings = client.default_settings()
    settings["api_token"] = "test-token-1234"
    settings["allow_control"] = allow_control
    return client.HiveClient(settings=settings, opener=opener)


def custom_sheet(workers_count=3):
    return {
        "id": 42, "name": "NEB rig", "workers_count": workers_count,
        "items": [{
            "coin": "NEB", "wal_id": "wallet1", "miner": "custom",
            "miner_alt": "srbminer_custom", "pool": "item-pool",
            "miner_config": {"url": "%URL%", "install_url": SRB_URL_OLD},
        }],
    }


# -- shaping ---------------------------------------------------------------

def test_shape_flight_sheet_custom_version_and_url_placeholder_pool():
    shaped = client.shape_flight_sheet(custom_sheet())
    assert shaped["id"] == 42 and shaped["name"] == "NEB rig"
    assert shaped["workers_count"] == 3
    item = shaped["items"][0]
    assert item == {"coin": "NEB", "miner": "custom",
                    "miner_alt": "srbminer_custom", "version": "2.6.5",
                    "pool": "item-pool"}


def test_shape_flight_sheet_builtin_ver_and_pool_fallbacks():
    sheet = {"id": 5, "name": None, "workers_count": 0, "items": [
        {"coin": "XMR", "miner": "srbminer_multi", "miner_alt": None,
         "pool": "item-pool",
         "miner_config": {"ver": "2.9.0", "url": "stratum+tcp://real:4444"}},
        {"coin": "BC", "miner": "srbminer_multi",
         "pool_urls": ["stratum+tcp://first:1", "stratum+tcp://second:2"],
         "miner_config": {"ver": "1.2.3", "url": "%URL%"}},
        {"coin": "ZEPH", "miner": "custom", "miner_config": {}},
    ]}
    items = client.shape_flight_sheet(sheet)["items"]
    assert items[0]["version"] == "2.9.0"
    assert items[0]["pool"] == "stratum+tcp://real:4444"
    assert items[1]["version"] == "1.2.3"
    assert items[1]["pool"] == "stratum+tcp://first:1"
    assert items[2]["version"] is None
    assert items[2]["pool"] is None


def test_shape_worker_flight_sheet_object():
    worker = {"id": 7, "flight_sheet": {
        "id": 42, "user_id": 1,
        "items": [{"coin": "NEB", "wal_id": "w", "miner": "srbminer_custom",
                   "miner_alt": None},
                  {"coin": "XMR", "miner": "xmrig"}]}}
    shaped = client.shape_worker(worker)
    assert shaped["flight_sheet_id"] == 42
    assert shaped["flight_sheet_label"] == "NEB · srbminer_custom, XMR · xmrig"


def test_shape_worker_flight_sheet_fallback_keys():
    assert client.shape_worker({"id": 1, "fs_id": 7})["flight_sheet_id"] == 7
    assert client.shape_worker({"id": 1, "fs_id": 7})["flight_sheet_label"] is None
    assert client.shape_worker(
        {"id": 1, "flight_sheet_id": 9})["flight_sheet_id"] == 9
    assert client.shape_worker({"id": 1})["flight_sheet_id"] is None


def test_list_flight_sheets_sorted_by_workers_then_id():
    sheets = [custom_sheet(workers_count=1),
              {"id": 9, "name": "busy", "workers_count": 10, "items": []},
              {"id": 3, "name": "also busy", "workers_count": 10, "items": []}]
    c = make_client(StatefulHive(sheets=sheets))
    out = c.list_flight_sheets()
    assert [s["id"] for s in out] == [3, 9, 42]
    assert out[-1]["items"][0]["version"] == "2.6.5"


# -- apply ------------------------------------------------------------------

def test_apply_flight_sheet_patches_worker_and_verifies():
    hive = StatefulHive(sheets=[custom_sheet()],
                        workers={(11, 7): {"id": 7, "flight_sheet": {"id": 1, "items": []}}})
    c = make_client(hive)
    out = c.apply_flight_sheet(11, 7, "42")
    assert out == {"ok": True, "farm_id": 11, "worker_id": 7,
                   "fs_id": 42, "verified": True}
    patches = hive.sent("PATCH")
    assert patches == [("PATCH", "/farms/11/workers/7", {"fs_id": 42})]
    # verification GET follows the PATCH
    assert hive.requests[-1][:2] == ("GET", "/farms/11/workers/7")


def test_apply_flight_sheet_control_gated():
    hive = StatefulHive(sheets=[custom_sheet()], workers={(11, 7): {"id": 7}})
    c = make_client(hive, allow_control=False)
    with pytest.raises(client.HiveError, match="control actions are disabled"):
        c.apply_flight_sheet(11, 7, 42)
    assert hive.requests == []


# -- SRBMiner version ---------------------------------------------------------

def test_set_srb_version_custom_rewrites_both_url_occurrences():
    sheet = custom_sheet()
    sheet["items"].append({
        "coin": "XMR", "miner": "custom",
        "miner_config": {"install_url": "https://example.com/other-1.0.tar.gz"}})
    hive = StatefulHive(sheets=[sheet])
    c = make_client(hive)
    out = c.set_srb_version(42, "2.7.1")
    assert out["fs_id"] == 42 and out["version"] == "2.7.1"
    assert out["items_changed"] == 1 and out["skipped"] == 1
    assert out["before_versions"] == ["2.6.5"]
    assert out["after_versions"] == ["2.7.1"]
    assert out["verified"] is True
    patches = hive.sent("PATCH")
    assert patches[0][1] == "/fs/42"
    url = patches[0][2]["items"][0]["miner_config"]["install_url"]
    assert url == ("https://github.com/doktor83/SRBMiner-Multi/releases/"
                   "download/2.7.1/srbminer_custom-2.7.1.tar.gz")
    assert url.count("2.7.1") == 2
    # skipped item untouched
    assert patches[0][2]["items"][1]["miner_config"]["install_url"] \
        == "https://example.com/other-1.0.tar.gz"


def test_set_srb_version_builtin_pin():
    sheet = {"id": 5, "name": "builtin", "workers_count": 2, "items": [
        {"coin": "XMR", "miner": "srbminer_multi", "miner_alt": None,
         "miner_config": {"ver": "2.9.0", "url": "stratum+tcp://p:1"}},
        {"coin": "BC", "miner": "srbminer_multi"}]}
    hive = StatefulHive(sheets=[sheet])
    c = make_client(hive)
    out = c.set_srb_version(5, "2.9.1")
    assert out["items_changed"] == 2 and out["skipped"] == 0
    assert out["before_versions"] == ["2.9.0", None]
    assert out["after_versions"] == ["2.9.1", "2.9.1"]
    assert out["verified"] is True
    items = hive.sent("PATCH")[0][2]["items"]
    assert items[0]["miner_config"]["ver"] == "2.9.1"
    assert items[0]["miner_alt"] == "ver. 2.9.1"
    assert items[1]["miner_config"] == {"ver": "2.9.1"}
    assert items[1]["miner_alt"] == "ver. 2.9.1"


def test_set_srb_version_unknown_builtin_build_is_friendly_422():
    sheet = {"id": 5, "name": None, "workers_count": 0, "items": [
        {"coin": "XMR", "miner": "srbminer_multi", "miner_config": {"ver": "2.9.0"}}]}
    hive = StatefulHive(sheets=[sheet], reject_versions={"9.9.9"})
    c = make_client(hive)
    with pytest.raises(client.HiveError) as ei:
        c.set_srb_version(5, "9.9.9")
    msg = str(ei.value)
    assert "Hive does not offer that build for the built-in miner" in msg
    assert "test-token-1234" not in msg
    # a 422 writes nothing
    assert hive.sheets[5]["items"][0]["miner_config"]["ver"] == "2.9.0"


def test_set_srb_version_falls_back_to_farm_scoped_read():
    hive = StatefulHive(sheets=[custom_sheet()], account_get_404=True)
    c = make_client(hive)
    out = c.set_srb_version(42, "2.7.1")
    assert out["verified"] is True
    assert out["after_versions"] == ["2.7.1"]
    assert ("GET", "/farms/11/fs/42", None) in hive.requests


def test_set_srb_version_no_srbminer_item_errors_without_patch():
    sheet = {"id": 8, "name": None, "workers_count": 0, "items": [
        {"coin": "XMR", "miner": "custom",
         "miner_config": {"install_url": "https://example.com/cpuminer-1.0.tar.gz"}},
        {"coin": "BC", "miner": "custom", "miner_config": {}}]}
    hive = StatefulHive(sheets=[sheet])
    c = make_client(hive)
    with pytest.raises(client.HiveError, match="no SRBMiner item on this flight sheet"):
        c.set_srb_version(8, "2.7.1")
    assert hive.sent("PATCH") == []


def test_set_srb_version_ignores_non_srbminer_builtin_items():
    sheet = {"id": 9, "name": None, "workers_count": 0, "items": [
        {"coin": "XMR", "miner": "xmrig", "miner_config": {"ver": "6.22.0"}},
        {"coin": "NEB", "miner": "srbminer_multi", "miner_config": {"ver": "2.9.0"}}]}
    hive = StatefulHive(sheets=[sheet])
    c = make_client(hive)
    out = c.set_srb_version(9, "2.9.1")
    assert out["items_changed"] == 1
    items = hive.sent("PATCH")[0][2]["items"]
    assert items[0]["miner_config"] == {"ver": "6.22.0"}
    assert "miner_alt" not in items[0]
    assert items[1]["miner_config"]["ver"] == "2.9.1"


def test_set_srb_version_rejects_non_version_strings():
    hive = StatefulHive(sheets=[custom_sheet()])
    c = make_client(hive)
    with pytest.raises(client.HiveError, match="version must look like"):
        c.set_srb_version(42, "../../etc")
    assert hive.sent("PATCH") == []


def test_set_srb_version_control_gated():
    hive = StatefulHive(sheets=[custom_sheet()])
    c = make_client(hive, allow_control=False)
    with pytest.raises(client.HiveError, match="control actions are disabled"):
        c.set_srb_version(42, "2.7.1")
    assert hive.requests == []


# -- dashboard routes ---------------------------------------------------------

class StubRouteClient:
    def __init__(self):
        self.calls = []

    def list_flight_sheets(self):
        self.calls.append(("list_flight_sheets",))
        return [{"id": 42, "name": "NEB rig", "workers_count": 3,
                 "items": [{"coin": "NEB", "miner": "custom",
                            "miner_alt": "srbminer_custom",
                            "version": "2.6.5", "pool": "item-pool"}]}]

    def apply_flight_sheet(self, farm_id, worker_id, fs_id):
        self.calls.append(("apply_flight_sheet", farm_id, worker_id, fs_id))
        return {"ok": True, "farm_id": farm_id, "worker_id": worker_id,
                "fs_id": fs_id, "verified": True}

    def set_srb_version(self, fs_id, version):
        self.calls.append(("set_srb_version", fs_id, version))
        return {"fs_id": fs_id, "version": version, "items_changed": 1,
                "skipped": 0, "verified": True,
                "before_versions": ["2.6.5"], "after_versions": [version]}


def _route_stub(monkeypatch):
    stub = StubRouteClient()
    monkeypatch.setattr(plugin_api, "_client", lambda: stub)
    return stub


def test_dashboard_flight_sheets_route(monkeypatch):
    stub = _route_stub(monkeypatch)
    out = plugin_api.flight_sheets()
    assert out["flight_sheets"][0]["name"] == "NEB rig"
    assert out["flight_sheets"][0]["items"][0]["version"] == "2.6.5"
    assert stub.calls == [("list_flight_sheets",)]


def test_dashboard_apply_route_gated_then_happy(monkeypatch):
    stub = _route_stub(monkeypatch)
    with pytest.raises(Exception) as ei:
        plugin_api.apply_flight_sheet(11, 7, plugin_api.FlightSheetBody(fs_id=42))
    assert ei.value.status_code == 403
    assert "control actions are disabled" in ei.value.detail
    assert stub.calls == []

    client.save_settings({"allow_control": True})
    out = plugin_api.apply_flight_sheet(11, 7, plugin_api.FlightSheetBody(fs_id=42))
    assert out["result"]["verified"] is True
    assert stub.calls == [("apply_flight_sheet", 11, 7, 42)]


def test_dashboard_srb_version_route_gated_then_happy(monkeypatch):
    stub = _route_stub(monkeypatch)
    with pytest.raises(Exception) as ei:
        plugin_api.set_srb_version(42, plugin_api.SrbVersionBody(version="2.7.1"))
    assert ei.value.status_code == 403
    assert "control actions are disabled" in ei.value.detail
    assert stub.calls == []

    client.save_settings({"allow_control": True})
    out = plugin_api.set_srb_version(42, plugin_api.SrbVersionBody(version="2.7.1"))
    assert out["result"]["after_versions"] == ["2.7.1"]
    assert stub.calls == [("set_srb_version", 42, "2.7.1")]


# -- agent tools ----------------------------------------------------------------

class StubToolClient:
    def __init__(self):
        self.calls = []

    def workers(self, farm_id):
        return {"data": [{"id": 7, "name": "rig one"}]}

    def list_flight_sheets(self):
        return [{"id": 42, "name": "NEB rig", "workers_count": 3,
                 "items": [{"coin": "NEB", "miner": "custom",
                            "miner_alt": "srbminer_custom",
                            "version": "2.6.5", "pool": "item-pool"}]}]

    def apply_flight_sheet(self, farm_id, worker_id, fs_id):
        self.calls.append((farm_id, worker_id, fs_id))
        return {"ok": True, "farm_id": farm_id, "worker_id": worker_id,
                "fs_id": fs_id, "verified": True}

    def set_srb_version(self, fs_id, version):
        return {"fs_id": fs_id, "version": version, "items_changed": 1,
                "skipped": 0, "verified": True,
                "before_versions": ["2.6.5"], "after_versions": [version]}


def _tool_stub(monkeypatch):
    stub = StubToolClient()
    monkeypatch.setattr(client, "HiveClient", lambda *a, **k: stub)
    return stub


def test_tools_flight_sheets_and_resolve_worker_by_name(monkeypatch):
    stub = _tool_stub(monkeypatch)
    out = json.loads(tools.flight_sheets({}))
    assert out[0]["items"][0]["version"] == "2.6.5"
    res = json.loads(tools.apply_flight_sheet(
        {"farm_id": 11, "worker": "rig one", "fs_id": 42}))
    assert res["verified"] is True
    assert stub.calls == [(11, 7, 42)]
    res2 = json.loads(tools.set_srb_version({"fs_id": 42, "version": "2.7.1"}))
    assert res2["after_versions"] == ["2.7.1"]


def test_hiveos_fs_subcommand_compact(monkeypatch):
    _tool_stub(monkeypatch)
    from hermes_plugin import _hiveos_command
    out = _hiveos_command("fs")
    assert "NEB rig" in out
    assert "2.6.5" in out
    assert "3 worker(s)" in out
