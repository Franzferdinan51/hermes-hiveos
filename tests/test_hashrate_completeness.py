"""Tests for the v0.2.8 hashrate-completeness shaping (synthetic data
mirroring the real miners_summary / miners_stats / farm-stats shapes)."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from hermes_plugin import client  # noqa: E402

WORKER = {
    "name": "rig",
    "stats": {"online": True, "gpus_online": 2, "gpus_offline": 0,
              "power_draw": 300},
    "miners_summary": {"hashrates": [{
        "miner": "custom", "ver": "1.0", "algo": "neb", "coin": "NEB",
        "hash": 800.0, "shares": 42, "dalgo": "cpucoin", "dhash": 0.9,
    }]},
    "miners_stats": {"hashrates": [{
        "miner": "custom", "algo": "neb", "coin": "NEB",
        "hashes": [400.0, 400.0], "dalgo": "cpucoin",
        "dhashes": [0.0, 0.45, 0.45],
    }]},
    "gpu_info": [{"bus_id": "b0", "model": "GPU"}, {"bus_id": "b1", "model": "GPU"}],
    "gpu_stats": [
        {"bus_id": "b0", "temp": 50, "fan": 40, "power": 150, "hash": 400.0},
        {"bus_id": "b1", "temp": 51, "fan": 40, "power": 150, "hash": 400.0},
    ],
    "versions": {"hive": "0.6-1", "kernel": "6.1"},
}


def test_worker_carries_coin_shares_and_miner_stats():
    w = client.shape_worker(WORKER)
    main = w["hashrates"][0]
    assert main["coin"] == "NEB" and main["shares"] == 42
    dual = w["hashrates"][1]
    assert dual["dual"] is True and dual["hash"] == 0.9
    ms = w["miner_stats"][0]
    assert ms["coin"] == "NEB" and ms["hashes"] == [400.0, 400.0]
    assert ms["dhashes"] == [0.0, 0.45, 0.45] and ms["unit"] == "H"


def test_farm_stats_shaping():
    out = client.shape_farm_stats({
        "hashrates": [{"algo": "neb", "hashrate": 1231790}],
        "hashrates_by_coin": [{"coin": "NEB", "algo": "neb",
                                "hashrate": 1231790}],
        "stats": {"devices_online": 5},
    })
    assert out["hashrates"] == [
        {"algo": "neb", "hash": 1231790, "unit": "H"}]
    assert out["hashrates_by_coin"][0]["coin"] == "NEB"
    assert out["stats"] == {"devices_online": 5}


def test_summary_states_hashrate_basis():
    out = client.build_summary([{"farm": {"id": 1, "name": "f"},
                                 "workers": [WORKER]}])
    assert "raw H/s" in out["hashrate_basis"]
    assert out["farms"][0]["workers"][0]["hashrates"][0]["coin"] == "NEB"
