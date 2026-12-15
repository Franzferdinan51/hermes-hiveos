# hermes-hiveos

A [Hermes Agent](https://github.com/NousResearch/hermes-agent) plugin for
[Hive OS](https://hiveos.farm) mining fleets: a sidebar dashboard, agent
tools, and a settings page for **your own** Hive OS API token.

Ships with no accounts, no fleet data and no credentials — everything it
shows comes from the Hive OS API at runtime, using the token you provide.

## What you get

- **Native Hermes sidebar page** (Hive OS, flame icon) in the Hermes
  desktop app, built from the app's UI SDK components and theme variables
  so it follows the current appearance (light or dark):
  - *Header* — flat page header with live connection badge, tab counts
    and a refresh button with last-updated age; tabs stay pinned while
    the page body scrolls.
  - *Overview* — KPI cards (farms, workers online, GPUs, power draw,
    problem rigs, fleet hashrate per coin/algo) plus a fleet-health bar
    and per-farm worker cards with status-coloured accents and stat
    chips (GPUs, power, hashrate, flight sheet).
  - *Workers* — every worker with Hive's own problem flags as badges
    (`overload`, `missed_unit`, `no_hashrate`, `overheated`, …), search,
    farm filter, problems-only checkbox and sorting by status/name/power/
    hashrate; expandable detail with GPU rows, facts, quick shell
    commands and two-step flight-sheet apply. Reboot uses the native    
    confirmation dialog.
  - *Messages* — recent worker messages per farm, with a farm picker,
    All/Errors/Warnings/Info filter, reload and rendered payloads.
  - *Flight Sheets* — searchable cards with item chips (coin, miner,
    version, pool, wallet), inline SRBMiner version editor for custom
    SRBMiner items, and an apply-to-worker picker with a two-step button.
  - *Settings* — native settings rows: API token (masked, never
    displayed back) and API base URL; refresh interval and the
    control-actions switch, with a connection test and confirmed Clear
    token action.
- **Agent tools**: `hiveos_status`, `hiveos_farms`, `hiveos_workers`,
  `hiveos_worker`, `hiveos_farm_stats`, `hiveos_messages`,
  `hiveos_summary` (one-call fleet summary with hashrates and totals),
  plus the control tools `hiveos_exec`, `hiveos_miner`, `hiveos_reboot`,
  `hiveos_apply_flight_sheet` (apply a sheet to a worker and verify),
  and `hiveos_set_srb_version` (set the SRBMiner version on a sheet and
  verify by reading it back). Read-only: `hiveos_flight_sheets` lists
  every flight sheet with resolved miner versions.
- **`/hiveos` slash command** — `status` / `farms` / `fs` at a glance
  (`fs` lists flight sheets compactly).

## Safety model

- **Read-only by default.** Control actions (shell exec on rigs, miner
  start/stop/restart, reboots, applying flight sheets, setting SRBMiner
  versions) are refused until you enable *Allow
  control actions* in Settings. Even then, the tools are meant to be
  used at your explicit direction — a well-behaved agent asks first.
- **Your token stays yours.** It is stored in
  `<hermes home>/hiveos-plugin/settings.json` with `0600` permissions
  (or read from the `HIVEOS_API_TOKEN` environment variable). The
  dashboard API only ever reports whether a token is set (never any
  characters of it). Nothing is sent anywhere except the Hive OS API.
  The API base must be `https` on `api2.hiveos.farm`; a custom base is
  rejected unless you explicitly opt in with the environment variable
  `HIVEOS_ALLOW_CUSTOM_API_BASE=1` (advanced, trusted endpoints only) —
  this prevents the bearer token from being sent to an arbitrary host.
- **No wallet tooling.** The plugin never touches wallets, flight-sheet
  wallet settings, or payouts.

## Install

1. Copy the plugin into your Hermes home:

   ```sh
   mkdir -p ~/.hermes/plugins/hermes-hiveos ~/.hermes/desktop-plugins/hermes-hiveos
   cp -R hermes_plugin/. ~/.hermes/plugins/hermes-hiveos/
   cp hermes_plugin/desktop/plugin.js ~/.hermes/desktop-plugins/hermes-hiveos/plugin.js
   ```

2. Restart Hermes (or reload plugins), then run **Reload desktop
   plugins** from ⌘K in the desktop app. The **Hive OS** entry appears
   in the sidebar.

3. Open the page, go to **Settings**, and paste a personal API token
   (Hive OS account → Settings → Authentication tokens). Hit **Test
   connection** — you should see your farm count.

Requirements: Hermes ≥ 0.21.5, Python 3.10+. The plugin itself uses
only the standard library for API calls.

## Notes on the Hive OS API

- The API sits behind Cloudflare, which rejects the default Python
  user-agent; the client sends a browser user-agent.
- There is no wake-on-LAN API command, and commands only reach
  **online** workers. `hiveos_exec` returns a command id; the result
  arrives as a worker message (see the Messages tab or
  `hiveos_messages`).
- A worker can report `online` while mining nothing — judge rigs by
  their `problems` flags and GPU counts, not the online flag alone.

## Development

```sh
python -m pytest tests/ -q
```

Tests use a fake transport — no network, no real token.

## License

MIT — see [LICENSE](LICENSE).
