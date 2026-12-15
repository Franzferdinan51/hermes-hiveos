# Changelog

## 0.5.0 — 2026-12-14

- Rebuilt the desktop page on the native Hermes UI SDK: `Button`, `Badge`,
  `Input`, `Select`, `Switch`, `Checkbox`, `SearchField`, `SegmentedControl`,
  `Tabs`, `Skeleton`, `ConfirmDialog`, `EmptyState`, `ListRow`/`ToggleRow` and
  `Codicon`, with every colour on `--ui-*` theme variables instead of a
  hardcoded dark palette and custom SVG icons. The page now follows the
  app's light/dark appearance and matches first-party Hermes views.
- Replaced the browser `window.confirm` on Reboot with the native
  `ConfirmDialog`; Clear token is confirmed the same way. Stale
  connection-test results clear when settings change.
- Fixed the duplicate Overload badge when Hive reports the problem as
  `overloaded`, and matched the health-bar offline segment to its muted
  legend.
- Fixed page header and tabs in place with an independently scrolling
  body; responsive filter toolbars and native settings rows.

## 0.4.2 — 2026-12-14

- Remove the decorative blurred gradient blobs from the page header (the
  green circle that showed behind the tabs area).

## 0.4.1 — 2026-12-14

- Fix the page header collapsing to a sliver when the body is taller than
  the viewport: the `overflow-hidden` hero header was a shrinkable flex
  item. It (and the error alert) now carry `shrink-0`.

## 0.4.0 — 2026-12-14

- Redesigned the Hive OS sidebar/desktop page: gradient hero header with
  live connection pill, tab counts and last-updated age; KPI cards with
  accent icons and a fleet-health bar; worker cards with status accent
  borders and stat chips; loading skeletons and empty states.
- New Workers tab controls: farm filter, sorting (status/name/power/
  hashrate), problems-only toggle and clear-filters.
- New Messages filter tabs (All/Errors/Warnings/Info) with counts and
  reload; new Flight Sheets search and item chips.
- Settings split into two cards (API access; refresh & control) with
  clearer controls.
- Fixed fleet hashrate cards dropping the coin label (the aggregator
  never stored `coin`, though the label read it).
- Sidebar nav icon changed to `flame`.

## 0.3.4 — 2026-12-14

- Settings cache now validates the settings file's mtime/size and the
  `HIVEOS_API_TOKEN` env value, so editing the file (or changing the env
  token) at runtime is picked up instead of serving stale settings.

## 0.3.3 — 2026-12-14

- Settings cache is keyed by settings path, so changing
  `HIVEOS_PLUGIN_SETTINGS`/`HERMES_HOME` at runtime no longer serves stale
  settings; `HERMES_HOME` env now takes precedence over the host helper,
  matching hermes-hiveswitch.
- `shape_worker` tolerates non-dict `stats`; `set_srb_version` rejects a
  non-list `items` payload with a curated `HiveError` instead of iterating
  garbage.

## 0.3.2 — 2026-12-14

- Control routes (`exec`, `miner`, `reboot`) now return HTTP 403 when
  control actions are disabled instead of a 502 wrapped error, matching
  the flight-sheet routes and the desktop UI's error handling.
- Shaping tolerates malformed `versions` payloads (non-dict) instead of
  raising `AttributeError` on worker detail; invalid flight sheet ids
  raise a curated `HiveError` rather than a raw `ValueError`.
- `hiveos_apply_flight_sheet` falls back to `worker_id` when `worker` is
  explicitly null.
- CHANGELOG backfilled for 0.3.0 and 0.3.1.

## 0.3.1 — 2026-12-14

- Flight sheet cards gain an Apply-to-worker picker (v0.3.1).

## 0.3.0 — 2026-12-14

- Flight sheet controls: list/apply/SRBMiner version in tools, dashboard
  API and desktop UI (`hiveos_flight_sheets`,
  `hiveos_apply_flight_sheet`, `hiveos_set_srb_version`).

## 0.2.8 — 2026-12-13

- Completeness: shaped workers now carry the rest of what the Hive
  API reports — each hashrate's `coin` and accepted `shares`, plus a
  `miner_stats` block with the miner's own per-device hash lists
  (per-GPU `hashes`, per-unit `dhashes` for the dual algo).
- `hiveos_farm_stats` is shaped now: hashrate totals by algo and by
  coin alongside the device stats, instead of a raw payload.
- Units are stated, not implied: the fleet summary carries a
  `hashrate_basis` note and the tool descriptions say hashrates are
  raw H/s as reported by the API (which provides no unit field).
- Dashboard: hashrate labels show the coin (e.g. "1.15 MH/s · NEB")
  when the API reports one.


## 0.2.7 — 2026-12-13

- Agent data: new `hiveos_summary` tool (and `/hiveos summary`) — a
  one-call fleet summary across all farms: per-worker online status,
  problem flags, GPU counts, power draw, hashrates, miner and hottest
  GPU temp, with per-farm and fleet totals. Per-farm failures are
  reported inline instead of failing the whole call.
- Agent data: `hiveos_workers` summary now includes GPU counts, total
  power draw and per-algo hashrate totals; `hiveos_messages` (tool)
  now attributes messages to their worker like the dashboard does.
  Message shaping is shared between the tools and the dashboard API.
- Docs: `hiveos_worker` tool description corrected to what the shaped
  worker actually contains.


## 0.2.6 — 2026-12-13

- Fix: Messages now show which worker each message came from. The API
  nests the worker as an object ({id, name}); the backend passed only
  flat worker_id/worker_name fields (never present), so attribution
  was silently dropped.


## 0.2.5 — 2026-12-13

- UX: "Quick commands" — one-tap preset buttons on every worker's exec
  console (GPU status, Miner log, Miner stats, Temperatures, Disk
  space, Memory, Uptime & load, Top processes, Recent system errors),
  so common rig checks no longer need shell knowledge. The command
  each button runs is its tooltip; output lands in Messages as usual.
  The free-text field stays, labelled as the advanced option.


## 0.2.4 — 2026-12-13

- UX: friendlier error messages (401/403/404, missing token, network
  failures and FastAPI `detail` bodies are translated to plain advice),
  with Retry and Dismiss actions on the error banner.
- UX: clickable Overview stat cards ("Workers online" and "Rigs with
  problems" jump to the Workers tab), problems-first ordering per farm
  on Overview, and quieter offline worker names with a wider expand
  target.
- UX: readable worker fact labels, power shown in kW at 1000 W and
  above, relative message timestamps (absolute time on hover) with a
  loading state, and a "Refreshing…" state on the Refresh button.
- Settings: "Token set" badge and helper text when a token is saved,
  and the test-connection result is coloured by outcome.
- Data accuracy: hashrates now come from miners_summary (the API has
  no top-level hashrates field, so none ever displayed), GPU detail
  rows merge gpu_stats readings (temp/fan/power/hash) with gpu_info
  identity, and worker facts are populated from versions/miners_summary.
- Data accuracy: the worker-detail route and tool now return the
  shaped worker like the list does, instead of the raw API payload
  (which included the rig's Hive password field).
- Fix: unrecognised errors now fall back to a generic friendly line
  instead of raw error text, the 404 advice only fires for a real
  backend 404, and re-clicking the selected farm on the Messages tab
  refetches instead of stranding the loading state.

## 0.2.3 — 2026-12-13

- Fix: saving settings (and every other POST) failed with a 422 from
  the plugin API. post() JSON.stringify'd the body before handing it
  to ctx.rest, which serializes the body itself — the API received a
  JSON string instead of an object. post() now passes the object
  through, matching the host contract.

## 0.2.2 — 2026-12-13

- Fix: every desktop-page API call 404'd. plugin.js prefixed its paths
  with /api/plugins/hermes-hiveos before handing them to ctx.rest, but
  ctx.rest already prefixes the plugin's own mount — the requests went
  to a doubled path. Paths are now passed through unchanged, matching
  how the host's ctx.rest is meant to be called.

## 0.2.1 — 2026-12-13

- Fix: the desktop plugin never appeared in the app. plugin.js imported
  `cn` from @hermes/plugin-sdk, which does not export it — the ESM link
  failed and the loader skipped the module silently. `cn` is now a local
  helper. (Import only names the SDK actually exports.)

## 0.2.0

- Security: `api_base` validated (https, no credentials/query/fragment,
  host must be `api2.hiveos.farm` unless `HIVEOS_ALLOW_CUSTOM_API_BASE=1`);
  token tail no longer exposed anywhere; upstream error bodies are never
  surfaced and the configured token is stripped from error text; settings
  written atomically with 0600 file / 0700 directory permissions; a
  settings-generation counter invalidates dashboard caches on any settings
  change; config sync only seeds settings on first run and never syncs
  `allow_control`.
- Dashboard API: `/messages` now uses the TTL cache; non-list farms/workers
  payloads return a clear "unexpected API response shape" error.
- Workers: per-GPU detail (`gpus`) in shaped output; expandable worker
  detail panel with GPU rows and miner/version facts; per-farm worker load
  errors shown on that farm; exec console (when control is enabled) with a
  jump to Messages; search by name and "problems only" filter; fleet
  hashrate summary per algorithm on Overview.
- UX: loading skeleton, "Updated x ago" (15s tick, absolute time on hover),
  empty states, connection status dot, token show/hide toggle, Save only
  when dirty, accessibility (labelled inputs, `aria-selected` tabs,
  `role="alert"` errors, stale-response guards).
- Tools: `hiveos_workers` returns shaped workers plus an online/problem
  summary.
