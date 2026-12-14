"""Tool schemas for the hermes-hiveos Hermes plugin — what the model sees.

Names are hiveos_-prefixed to avoid collisions with other plugins.
Read tools are always available; the control tools (exec, miner,
reboot) additionally require the plugin's allow_control setting.
"""


def _schema(name, description, properties, required=()):
    return {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": properties,
            "required": list(required),
        },
    }


_INT = {"type": "integer"}
_STR = {"type": "string"}

STATUS = _schema(
    "hiveos_status",
    "Check the Hive OS plugin: whether an API token is configured, the "
    "API base in use, and whether control actions are enabled. Use this "
    "first when anything Hive-related fails.",
    {})

FARMS = _schema(
    "hiveos_farms",
    "List the user's Hive OS farms (id, name, worker count).",
    {})

WORKERS = _schema(
    "hiveos_workers",
    "List the workers of one Hive OS farm with live status: online, "
    "GPUs online/offline, power draw, hashrates, and Hive's own problem "
    "flags (e.g. overload, missed_unit, no_hashrate, overheated).",
    {"farm_id": _INT},
    required=("farm_id",))

WORKER = _schema(
    "hiveos_worker",
    "Full detail for one Hive OS worker: GPUs with live readings "
    "(temp/fan/power/hash), hashrates with coin and accepted shares, "
    "the miner's own per-device hash lists, miner name and version, "
    "Hive OS and kernel versions, and Hive's own problem flags. "
    "Hashrates are raw H/s as reported by the Hive API.",
    {"farm_id": _INT, "worker_id": _INT},
    required=("farm_id", "worker_id"))

FARM_STATS = _schema(
    "hiveos_farm_stats",
    "Aggregate stats for one Hive OS farm: total hashrate by algo and "
    "by coin (raw H/s), plus device counts and power stats.",
    {"farm_id": _INT},
    required=("farm_id",))

MESSAGES = _schema(
    "hiveos_messages",
    "Recent worker messages for a farm, with payloads — this is where "
    "command results (including exec output) are reported.",
    {"farm_id": _INT},
    required=("farm_id",))

EXEC = _schema(
    "hiveos_exec",
    "Run a shell command on an ONLINE Hive OS worker and return the "
    "queued command id; the result lands in the farm's worker messages "
    "(see hiveos_messages). CONTROL ACTION: requires the plugin's "
    "allow_control setting and should only be used when the user "
    "explicitly asks for something on that rig.",
    {"farm_id": _INT, "worker_id": _INT, "cmd": _STR},
    required=("farm_id", "worker_id", "cmd"))

MINER = _schema(
    "hiveos_miner",
    "Start, stop or restart the miner on a Hive OS worker. CONTROL "
    "ACTION: requires allow_control and the user's explicit direction.",
    {"farm_id": _INT, "worker_id": _INT,
     "action": {"type": "string", "enum": ["start", "stop", "restart"]}},
    required=("farm_id", "worker_id", "action"))

REBOOT = _schema(
    "hiveos_reboot",
    "Reboot a Hive OS worker. CONTROL ACTION: requires allow_control "
    "and the user's explicit direction.",
    {"farm_id": _INT, "worker_id": _INT},
    required=("farm_id", "worker_id"))

FLIGHT_SHEETS = _schema(
    "hiveos_flight_sheets",
    "List the account's Hive OS flight sheets: id, name, workers_count, "
    "and per item the coin, miner, miner_alt, resolved miner version, "
    "and pool. Read-only.",
    {})

APPLY_FLIGHT_SHEET = _schema(
    "hiveos_apply_flight_sheet",
    "Apply a flight sheet to one Hive OS worker, then verify the worker "
    "reports that sheet. CONTROL ACTION: requires allow_control and the "
    "user's explicit direction. 'worker' may be a worker id or its name.",
    {"farm_id": _INT,
     "worker": {"type": ["integer", "string"]},
     "fs_id": _INT},
    required=("farm_id", "worker", "fs_id"))

SET_SRB_VERSION = _schema(
    "hiveos_set_srb_version",
    "Set the SRBMiner version on a flight sheet and verify by reading "
    "the sheet back: custom SRBMiner items get their install_url "
    "rewritten, built-in miners get a ver pin. CONTROL ACTION: requires "
    "allow_control and the user's explicit direction.",
    {"fs_id": _INT, "version": _STR},
    required=("fs_id", "version"))

SUMMARY = _schema(
    "hiveos_summary",
    "One-call fleet summary across ALL farms: each worker's online "
    "status, problem flags, GPU counts, power draw, hashrates, miner "
    "and hottest GPU temp, plus per-farm and fleet totals (workers "
    "online, GPUs online, total watts, hashrate by algo). Hashrates "
    "are raw H/s as reported by the Hive API (it has no unit field). "
    "Use this for 'how is the fleet doing' questions instead of "
    "calling hiveos_farms and hiveos_workers repeatedly.",
    {})

ALL = [STATUS, FARMS, WORKERS, WORKER, FARM_STATS, MESSAGES, SUMMARY,
       FLIGHT_SHEETS, APPLY_FLIGHT_SHEET, SET_SRB_VERSION, EXEC, MINER, REBOOT]
