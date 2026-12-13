"""Tests for the agent-facing summary builders and message shaping."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from hermes_plugin import client  # noqa: E402


def _worker(name, online=True, problems=(), power=100, hashes=(), temps=()):
    return {
        "name": name,
        "stats": {
            "online": online,
            "problems": list(problems),
            "gpus_online": len(temps),
            "gpus_offline": 0,
            "power_draw": power,
        },
        "miners_summary": {"hashrates": [
            {"miner": "custom", "ver": "1.0", "algo": a, "hash": h}
            for a, h in hashes
        ]},
        "gpu_info": [{"bus_id": f"b{i}", "model": "GPU"} for i in range(len(temps))],
        "gpu_stats": [
            {"bus_id": f"b{i}", "temp": t, "fan": 50, "power": 50, "hash": 10.0}
            for i, t in enumerate(temps)
        ],
        "versions": {"hive": "0.6-1", "kernel": "6.1"},
    }


def test_shape_message_attributes_nested_worker():
    m = {"id": 1, "type": "info", "title": "nvidia-smi", "time": 5,
         "worker": {"id": 9, "farm_id": 3, "name": "rig one", "extra": "drop"}}
    shaped = client.shape_message(m)
    assert shaped["worker"] == {"id": 9, "name": "rig one"}
    assert shaped["title"] == "nvidia-smi"


def test_summarize_workers_rolls_up_totals():
    shaped = [client.shape_worker(w) for w in (
        _worker("a", hashes=(("neb", 300), ("x", 5)), power=120),
        _worker("b", online=False, problems=("overload",),
                hashes=(("neb", 200),), power=0),
    )]
    roll = client.summarize_workers(shaped)
    assert roll["total"] == 2 and roll["online"] == 1
    assert roll["with_problems"] == 1
    assert roll["power_draw_w"] == 120
    assert roll["hashrates"] == [
        {"algo": "neb", "hash": 500, "unit": "H"},
        {"algo": "x", "hash": 5, "unit": "H"},
    ]


def test_build_summary_fleet_and_errors():
    out = client.build_summary([
        {"farm": {"id": 1, "name": "farm one"},
         "workers": [_worker("a", hashes=(("neb", 300),), temps=(55, 61))]},
        {"farm": {"id": 2, "name": "farm two"}, "workers": [],
         "error": "boom"},
    ])
    assert out["totals"]["total"] == 1
    assert out["totals"]["hashrates"] == [
        {"algo": "neb", "hash": 300, "unit": "H"}]
    w = out["farms"][0]["workers"][0]
    assert w["max_gpu_temp_c"] == 61
    assert w["miner"] == "custom"
    assert out["farms"][1]["error"] == "boom"
