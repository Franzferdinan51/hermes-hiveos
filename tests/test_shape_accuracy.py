"""Accuracy tests: shape_worker against payloads that mirror the real
Hive OS API structure (miners_summary / gpu_info / gpu_stats / versions),
with synthetic values. The real API has no top-level "hashrates" field
and no "gpus" list on worker payloads."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from hermes_plugin import client  # noqa: E402


def real_shaped_payload():
    return {
        "id": 111,
        "farm_id": 222,
        "name": "rig one",
        "stats": {
            "online": True,
            "problems": ["overload"],
            "overloaded": True,
            "gpus_online": 2,
            "gpus_offline": 0,
            "power_draw": 250,
        },
        "miners_summary": {
            "hashrates": [
                {
                    "miner": "custom",
                    "ver": "3.9.5",
                    "algo": "neb",
                    "coin": "NEB",
                    "hash": 400000,
                    "dalgo": "randomzecnero",
                    "dhash": 10.5,
                }
            ]
        },
        "gpu_info": [
            {"bus_id": "23:00.0", "model": "Tesla V100-PCIE-12GB", "name": "Tesla V100"},
            {"bus_id": "24:00.0", "model": "Tesla V100-PCIE-12GB", "name": "Tesla V100"},
        ],
        "gpu_stats": [
            {"bus_id": "23:00.0", "temp": 55, "fan": 40, "power": 125, "hash": 200000.0},
            {"bus_id": "24:00.0", "temp": 57, "fan": 42, "power": 125, "hash": 200000.0},
        ],
        "versions": {"hive": "0.6-231@261130", "kernel": "6.12.0-hiveos #95"},
    }


def test_hashrates_come_from_miners_summary_in_raw_hps():
    w = client.shape_worker(real_shaped_payload())
    assert w["hashrates"][0] == {"algo": "neb", "coin": "NEB", "hash": 400000, "unit": "H", "shares": None}
    # dual-mining second algo is surfaced too
    assert w["hashrates"][1] == {"algo": "randomzecnero", "coin": None, "hash": 10.5, "unit": "H", "shares": None, "dual": True}


def test_gpu_rows_merge_info_and_stats():
    w = client.shape_worker(real_shaped_payload())
    assert len(w["gpus"]) == 2
    g = w["gpus"][0]
    assert g["model"] == "Tesla V100-PCIE-12GB"
    assert g["temp"] == 55 and g["fan"] == 40 and g["power"] == 125
    assert g["hash"] == 200000.0
    assert w["gpu_models"] == ["Tesla V100-PCIE-12GB", "Tesla V100-PCIE-12GB"]


def test_facts_fields_populated_from_versions_and_summary():
    w = client.shape_worker(real_shaped_payload())
    assert w["miner"] == "custom"
    assert w["miner_version"] == "3.9.5"
    assert w["version"] == "0.6-231@261130"
    assert w["kernel"] == "6.12.0-hiveos #95"


def test_stats_fields_pass_through():
    w = client.shape_worker(real_shaped_payload())
    assert w["online"] is True
    assert w["problems"] == ["overload"]
    assert w["gpus_online"] == 2 and w["power_draw"] == 250


def test_no_password_or_raw_fields_leak():
    payload = real_shaped_payload()
    payload["password"] = "should-not-survive-shaping"
    w = client.shape_worker(payload)
    assert "password" not in w
