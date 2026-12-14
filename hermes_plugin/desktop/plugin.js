/**
 * hermes-hiveos — desktop page for the Hermes app.
 *
 * Install: copy this file to
 *   <hermes home>/desktop-plugins/hermes-hiveos/plugin.js
 * then run "Reload desktop plugins" from ⌘K in the desktop app.
 * (Folder name must equal the plugin id: hermes-hiveos.)
 *
 * Contributes a full page at /hiveos plus a sidebar nav row.
 * Data comes from the plugin's own Python backend
 * (hermes_plugin/dashboard/plugin_api.py, mounted at
 * /api/plugins/hermes-hiveos) via ctx.rest. The backend talks to the
 * Hive OS API with the token from the plugin's settings — the token
 * itself never reaches this page.
 *
 * Plain ESM, loaded uncompiled — UI is jsx() calls, not JSX syntax.
 * Only @hermes/plugin-sdk and react imports resolve.
 */

import { host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const cn = (...parts) => parts.filter(Boolean).join(' ')

const ID = 'hermes-hiveos'
let CTX = null

function rest(path, opts) {
  return CTX.rest(path, opts)
}

function post(path, body) {
  return rest(path, { method: 'POST', body })
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function fmtTime(unix) {
  if (!unix) return ''
  try {
    return new Date(unix * 1000).toLocaleString()
  } catch (e) {
    return ''
  }
}

function fmtHash(h) {
  if (!h || h.hash == null) return ''
  const units = ['', 'K', 'M', 'G', 'T', 'P']
  let v = Number(h.hash)
  let u = 0
  const given = (h.unit || '').toUpperCase()
  const startAt = units.findIndex((x, i) => i > 0 && given.startsWith(x))
  if (startAt > 0) u = startAt
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000
    u += 1
  }
  return `${v.toFixed(v >= 100 ? 0 : 2)} ${units[u]}H/s${(h.coin || h.algo) ? ` · ${h.coin || h.algo}` : ''}`
}

function fmtAgo(date, now) {
  if (!date) return ''
  const secs = Math.max(0, Math.round(((now || new Date()) - date) / 1000))
  if (secs < 5) return 'just now'
  if (secs < 60) return `${secs}s ago`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

function fmtPower(w) {
  if (w == null) return ''
  return w >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${w} W`
}

function friendlyError(e) {
  let text = String((e && e.message) || e)
  const prefix = "Error invoking remote method 'hermes:api': Error:"
  if (text.startsWith(prefix)) text = text.slice(prefix.length).trimStart()
  const statusMatch = text.match(/^(\d{3}):/)
  const status = statusMatch ? Number(statusMatch[1]) : null
  // Pull a FastAPI detail (a string, or a validation-error array) out of
  // the body when there is one.
  let detail = null
  try {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      const obj = JSON.parse(text.slice(start, end + 1))
      if (obj && 'detail' in obj) {
        if (typeof obj.detail === 'string') detail = obj.detail
        else if (Array.isArray(obj.detail)) {
          detail = obj.detail.map(d => (d && d.msg) || '').filter(Boolean).join(', ')
        }
      }
    }
  } catch (_) {}
  const hay = detail || text
  if (hay.includes('no Hive OS API token configured')) {
    return 'No API token saved yet \u2014 add one on the Settings tab.'
  }
  if (hay.includes('Failed to fetch') || hay.includes('NetworkError') || hay.includes('ECONNREFUSED')) {
    return 'Cannot reach the plugin backend. Is the Hermes gateway running?'
  }
  if (status === 404) {
    return 'The plugin backend did not recognise that request (404). Try Reload desktop plugins from the command palette.'
  }
  // Messages written by this plugin's own backend/client are already
  // plain-language and safe to show verbatim. Anything else (raw
  // upstream or framework text) falls through to a generic line, so no
  // raw error dump can reach the page.
  if (detail && (
    detail.startsWith('Hive OS') ||
    detail.startsWith('could not reach the Hive OS API') ||
    detail.startsWith('control actions are disabled') ||
    detail.startsWith('no SRBMiner item on this flight sheet') ||
    detail.startsWith('unexpected API response shape')
  )) {
    return detail
  }
  return 'Something went wrong talking to Hive OS. Try Refresh \u2014 if it keeps happening, check the Settings tab.'
}

const FACT_LABELS = {
  miner: 'Miner',
  miner_version: 'Miner version',
  version: 'Hive OS',
  os: 'OS',
  kernel: 'Kernel',
  image_version: 'Image',
  agent_version: 'Agent'
}

function gpuField(g, keys) {
  for (const k of keys) { if (g && g[k] != null) return g[k] }
  return null
}

// One-tap commands for the worker exec console: plain-English labels so
// nobody has to know shell. Output lands in the farm's Messages, like a
// typed command. The command itself is the button tooltip.
const PRESET_COMMANDS = [
  { label: 'GPU status', cmd: 'nvidia-smi' },
  { label: 'Miner log', cmd: 'miner log | tail -60' },
  { label: 'Miner stats', cmd: 'miner stat' },
  { label: 'Temperatures', cmd: 'sensors' },
  { label: 'Disk space', cmd: 'df -h' },
  { label: 'Memory', cmd: 'free -h' },
  { label: 'Uptime & load', cmd: 'uptime' },
  { label: 'Top processes', cmd: 'ps aux --sort=-%cpu | head -12' },
  { label: 'Recent system errors', cmd: 'dmesg | tail -50' }
]

function detailGpuRows(detail, worker) {
  const src = (detail && (detail.gpus || detail.gpu_info)) || (worker && worker.gpus) || []
  if (!Array.isArray(src)) return []
  return src.filter(g => g && typeof g === 'object').map(g => ({
    model: gpuField(g, ['model', 'name']),
    temp: gpuField(g, ['temp', 'temperature']),
    fan: gpuField(g, ['fan', 'fan_speed']),
    power: gpuField(g, ['power', 'power_draw']),
    hash: gpuField(g, ['hash'])
  }))
}

const PROBLEM_LABELS = {
  overload: 'Overload',
  missed_unit: 'Missed unit',
  no_hashrate: 'No hashrate',
  overheated: 'Overheated',
  low_hashrate: 'Low hashrate',
  invalid: 'Invalid shares'
}

function problemSeverity(p) {
  if (p === 'no_hashrate' || p === 'missed_unit' || p === 'overheated') return 'bad'
  return 'warn'
}

// ---------------------------------------------------------------------------
// Styles (same visual family as the other Hermes desktop plugins)
// ---------------------------------------------------------------------------

const pageCls = 'flex h-full flex-col gap-4 overflow-y-auto p-5'
const cardCls = 'flex flex-col gap-2.5 rounded-2xl border border-transparent bg-white/[0.03] p-4 shadow-sm'
const statCardCls = 'flex flex-col gap-1 rounded-2xl border border-transparent bg-white/[0.03] p-4 shadow-sm'
const sectionTitleCls = 'text-[11px] font-semibold uppercase tracking-[0.14em] opacity-60'
const btnCls =
  'inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-1.5 text-[13px] font-medium transition hover:bg-white/[0.1] disabled:opacity-50'
const primaryBtnCls =
  'inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/80 px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50'
const dangerBtnCls =
  'inline-flex items-center gap-1.5 rounded-lg bg-red-500/15 px-3 py-1.5 text-[13px] font-medium text-red-300 transition hover:bg-red-500/25 disabled:opacity-50'
const inputCls =
  'w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-[13px] outline-none transition focus:border-indigo-400/60'
const tabCls = active =>
  cn(
    'rounded-lg px-3 py-1.5 text-[13px] font-medium transition',
    active ? 'bg-white/[0.1]' : 'opacity-60 hover:bg-white/[0.05] hover:opacity-100'
  )
const badgeBase = 'inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium'
const badgeOk = cn(badgeBase, 'bg-emerald-500/15 text-emerald-300')
const badgeOff = cn(badgeBase, 'bg-white/[0.07] opacity-70')
const badgeWarn = cn(badgeBase, 'bg-amber-500/15 text-amber-300')
const badgeBad = cn(badgeBase, 'bg-red-500/15 text-red-300')

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function ProblemBadges({ problems }) {
  if (!problems || !problems.length) return null
  return jsx('span', {
    className: 'inline-flex flex-wrap gap-1',
    children: problems.map(p =>
      jsx('span', {
        key: p,
        className: problemSeverity(p) === 'bad' ? badgeBad : badgeWarn,
        children: PROBLEM_LABELS[p] || p
      })
    )
  })
}

function StatCard({ label, value, sub, onClick }) {
  const children = [
    jsx('div', { className: sectionTitleCls, children: label }),
    jsx('div', { className: 'text-xl font-semibold leading-none', children: value }),
    sub ? jsx('div', { className: 'text-xs opacity-60', children: sub }) : null
  ]
  if (onClick) {
    return jsxs('button', {
      type: 'button',
      className: cn(statCardCls, 'text-left transition hover:bg-white/[0.06] cursor-pointer'),
      onClick,
      children
    })
  }
  return jsxs('div', { className: statCardCls, children })
}

function sheetOptionLabel(s) {
  const first = (s.items || []).find(i => i && (i.coin || i.miner)) || {}
  const parts = [s.name || `Sheet ${s.id}`, first.coin, first.miner].filter(Boolean)
  return parts.join(' · ')
}

function sheetItemLine(item) {
  const minerPart = [item.miner, item.miner_alt].filter(Boolean).join(' ')
  return [item.coin, minerPart, item.version || '—', item.pool].filter(Boolean).join(' · ')
}

function WorkerRow({ worker, farmId, controls, onControl, onShowMessages, busy, flightSheets, onRefreshWorkers }) {
  const w = worker
  const [expanded, setExpanded] = useState(false)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [cmd, setCmd] = useState('')
  const [execMsg, setExecMsg] = useState('')
  const [execBusy, setExecBusy] = useState(false)
  const [fsSel, setFsSel] = useState('')
  const [fsArmed, setFsArmed] = useState(false)
  const [fsMsg, setFsMsg] = useState('')
  const [fsBusy, setFsBusy] = useState(false)
  const fsArmTimer = useRef(null)

  const toggle = () => {
    const next = !expanded
    setExpanded(next)
    if (next && farmId != null && w.id != null) {
      setDetailLoading(true)
      setDetailError('')
      rest(`/farms/${farmId}/workers/${w.id}`)
        .then(d => setDetail(d && d.worker ? d.worker : d))
        .catch(e => setDetailError(friendlyError(e)))
        .finally(() => setDetailLoading(false))
    }
  }

  const runExec = async () => {
    if (!cmd.trim()) return
    setExecBusy(true)
    setExecMsg('')
    try {
      await post(`/farms/${farmId}/workers/${w.id}/exec`, { cmd: cmd.trim() })
      setExecMsg('Command sent. Output lands in Messages for this farm.')
    } catch (e) {
      setExecMsg(`Failed: ${friendlyError(e)}`)
    } finally {
      setExecBusy(false)
    }
  }

  const runPreset = async (preset) => {
    setExecBusy(true)
    setExecMsg('')
    try {
      await post(`/farms/${farmId}/workers/${w.id}/exec`, { cmd: preset.cmd })
      setExecMsg(`Command sent (${preset.label}). Output lands in Messages for this farm.`)
    } catch (e) {
      setExecMsg(`Failed: ${friendlyError(e)}`)
    } finally {
      setExecBusy(false)
    }
  }

  useEffect(() => () => {
    if (fsArmTimer.current) clearTimeout(fsArmTimer.current)
  }, [])

  const applyFlightSheetClick = async () => {
    if (!fsSel) return
    if (!fsArmed) {
      setFsArmed(true)
      if (fsArmTimer.current) clearTimeout(fsArmTimer.current)
      fsArmTimer.current = setTimeout(() => setFsArmed(false), 4000)
      return
    }
    if (fsArmTimer.current) clearTimeout(fsArmTimer.current)
    setFsArmed(false)
    setFsBusy(true)
    setFsMsg('')
    try {
      await post(`/workers/${farmId}/${w.id}/flight-sheet`, { fs_id: Number(fsSel) })
      setFsMsg('Flight sheet applied.')
      if (onRefreshWorkers) onRefreshWorkers()
    } catch (e) {
      setFsMsg(`Failed: ${friendlyError(e)}`)
    } finally {
      setFsBusy(false)
    }
  }

  const gpuRows = detailGpuRows(detail, w)
  const factSource = detail || w
  const facts = ['miner', 'miner_version', 'version', 'os', 'kernel', 'image_version', 'agent_version']
    .filter(k => factSource && factSource[k] != null && factSource[k] !== '')
    .map(k => {
      const v = factSource[k]
      return [k, (v && typeof v === 'object') ? JSON.stringify(v) : String(v)]
    })

  const detailPanel = expanded
    ? jsxs('div', {
        className: 'flex flex-col gap-2 border-t border-white/10 pt-2',
        children: [
          detailLoading ? jsx('div', { className: 'text-[13px] opacity-60', children: 'Loading worker detail…' }) : null,
          detailError ? jsx('div', { className: 'text-[13px] text-red-300', children: `Detail failed: ${detailError}` }) : null,
          gpuRows.length
            ? jsxs('div', {
                className: 'flex flex-col gap-1 text-[13px]',
                children: [
                  jsx('div', { className: sectionTitleCls, children: 'GPUs' }),
                  ...gpuRows.map((g, i) =>
                    jsx('div', {
                      key: i, className: 'flex flex-wrap gap-x-4',
                      children: [
                        g.model != null ? jsx('span', { children: String(g.model) }) : null,
                        g.temp != null ? jsx('span', { children: `${g.temp}°C` }) : null,
                        g.fan != null ? jsx('span', { children: `fan ${g.fan}` }) : null,
                        g.power != null ? jsx('span', { children: fmtPower(g.power) }) : null,
                        g.hash != null ? jsx('span', { children: fmtHash({ hash: g.hash, unit: 'H' }) }) : null
                      ]
                    })
                  )
                ]
              })
            : null,
          facts.length
            ? jsxs('div', {
                className: 'flex flex-col gap-1 text-[13px] opacity-80',
                children: [
                  jsx('div', { className: sectionTitleCls, children: 'Facts' }),
                  ...facts.map(([k, v]) => jsx('div', { key: k, children: `${FACT_LABELS[k] || k}: ${v}` }))
                ]
              })
            : null,
          !detailLoading && !detailError && !gpuRows.length && !facts.length
            ? jsx('div', { className: 'text-[13px] opacity-60', children: 'No GPU detail reported.' })
            : null
        ]
      })
    : null

  const execConsole = controls
    ? jsxs('div', {
        className: 'flex flex-col gap-1.5 pt-1',
        children: [
          jsx('div', { className: sectionTitleCls, children: 'Quick commands' }),
          jsxs('div', {
            className: 'flex flex-wrap gap-1.5',
            children: PRESET_COMMANDS.map(pc => jsx('button', {
              key: pc.cmd, type: 'button', className: btnCls,
              disabled: execBusy || busy, title: pc.cmd,
              onClick: () => runPreset(pc), children: pc.label
            }))
          }),
          jsxs('div', {
            className: 'flex gap-2',
            children: [
              jsx('input', {
                className: inputCls, type: 'text', value: cmd,
                placeholder: 'Custom shell command (advanced)…', 'aria-label': `Exec command for ${w.name || w.id}`,
                onChange: e => setCmd(e.target.value)
              }),
              jsx('button', {
                type: 'button', className: btnCls, disabled: execBusy || busy || !cmd.trim(),
                onClick: runExec, children: 'Run'
              })
            ]
          }),
          execMsg
            ? jsxs('div', {
                className: 'flex flex-wrap items-center gap-2 text-xs opacity-80',
                children: [
                  jsx('span', { children: execMsg }),
                  execMsg.startsWith('Command sent')
                    ? jsx('button', {
                        type: 'button', className: btnCls,
                        onClick: () => onShowMessages && onShowMessages(farmId),
                        children: 'Open Messages'
                      })
                    : null
                ]
              })
            : null
        ]
      })
    : null

  const fsControls = controls && flightSheets && flightSheets.length
    ? jsxs('div', {
        className: 'flex flex-col gap-1.5 pt-1',
        children: [
          jsx('div', { className: sectionTitleCls, children: 'Flight sheet' }),
          jsxs('div', {
            className: 'flex flex-wrap gap-2',
            children: [
              jsx('select', {
                className: inputCls + ' max-w-xs', value: fsSel,
                'aria-label': `Flight sheet for ${w.name || w.id}`,
                onChange: e => { setFsSel(e.target.value); setFsArmed(false) },
                children: [
                  jsx('option', { value: '', children: 'Choose a flight sheet…' }),
                  ...flightSheets.map(s =>
                    jsx('option', { key: s.id, value: String(s.id), children: sheetOptionLabel(s) })
                  )
                ]
              }),
              jsx('button', {
                type: 'button', className: fsArmed ? dangerBtnCls : btnCls,
                disabled: fsBusy || busy || !fsSel,
                onClick: applyFlightSheetClick,
                children: fsArmed ? 'Confirm apply?' : 'Apply'
              })
            ]
          }),
          fsMsg
            ? jsx('div', {
                className: cn('text-xs opacity-80', fsMsg.startsWith('Failed') && 'text-red-300'),
                children: fsMsg
              })
            : null
        ]
      })
    : null

  return jsxs('div', {
    className: cardCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx('button', {
            type: 'button', className: cn('text-left text-sm font-semibold flex-1', !w.online && 'opacity-70'),
            'aria-expanded': expanded, onClick: toggle,
            title: 'Toggle worker detail',
            children: `${expanded ? '▾' : '▸'} ${w.name || `worker ${w.id}`}`
          }),
          jsx('span', { className: w.online ? badgeOk : badgeOff, children: w.online ? 'Online' : 'Offline' }),
          jsx(ProblemBadges, { problems: w.problems }),
          w.overloaded && !(w.problems || []).includes('overload')
            ? jsx('span', { className: badgeWarn, children: 'Overload' })
            : null
        ]
      }),
      jsxs('div', {
        className: 'flex flex-wrap gap-x-4 gap-y-1 text-[13px] opacity-80',
        children: [
          w.gpus_online != null
            ? jsx('span', { children: `GPUs ${w.gpus_online} online${w.gpus_offline ? ` · ${w.gpus_offline} offline` : ''}` })
            : null,
          w.power_draw != null ? jsx('span', { children: fmtPower(w.power_draw) }) : null,
          ...(w.hashrates || []).map((h, i) => jsx('span', { key: i, children: fmtHash(h) })),
          w.gpu_models && w.gpu_models.length
            ? jsx('span', { className: 'opacity-70', children: w.gpu_models.filter(Boolean).join(', ') })
            : null,
          (w.flight_sheet_label || w.flight_sheet_id != null)
            ? jsx('span', {
                className: 'opacity-80',
                children: `Flight sheet: ${w.flight_sheet_label || `Sheet ${w.flight_sheet_id}`}${w.flight_sheet_id != null ? ` (#${w.flight_sheet_id})` : ''}`
              })
            : null
        ]
      }),
      detailPanel,
      controls
        ? jsxs('div', {
            className: 'flex gap-2 pt-1',
            children: [
              jsx('button', {
                type: 'button', className: btnCls, disabled: busy,
                onClick: () => onControl('miner', farmId, w, 'restart'),
                children: 'Restart miner'
              }),
              jsx('button', {
                type: 'button', className: dangerBtnCls, disabled: busy,
                onClick: () => {
                  if (window.confirm(`Reboot ${w.name}?`)) onControl('reboot', farmId, w)
                },
                children: 'Reboot…'
              })
            ]
          })
        : null,
      fsControls,
      execConsole
    ]
  })
}

function SrbVersionEditor({ sheet, item, controls, onChanged }) {
  const [version, setVersion] = useState(item.version || '')
  const [armed, setArmed] = useState(false)
  const [msg, setMsg] = useState('')
  const [busyLocal, setBusyLocal] = useState(false)
  const timer = useRef(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  useEffect(() => { setVersion(item.version || '') }, [item.version])

  if (!(item.miner === 'custom')) return null

  const onClick = async () => {
    const v = version.trim()
    if (!v) return
    if (!armed) {
      setArmed(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setArmed(false), 4000)
      return
    }
    if (timer.current) clearTimeout(timer.current)
    setArmed(false)
    setBusyLocal(true)
    setMsg('')
    try {
      await post(`/flight-sheets/${sheet.id}/srb-version`, { version: v })
      setMsg('SRBMiner version updated.')
      if (onChanged) onChanged()
    } catch (e) {
      setMsg(`Failed: ${friendlyError(e)}`)
    } finally {
      setBusyLocal(false)
    }
  }

  return jsxs('div', {
    className: 'flex flex-col gap-1 pt-1',
    children: [
      jsxs('div', {
        className: 'flex flex-wrap gap-2',
        children: [
          jsx('input', {
            className: inputCls + ' max-w-[180px]', type: 'text', value: version,
            'aria-label': `SRBMiner version for sheet ${sheet.id}`,
            placeholder: 'SRBMiner version…',
            onChange: e => { setVersion(e.target.value); setArmed(false) }
          }),
          controls
            ? jsx('button', {
                type: 'button', className: armed ? dangerBtnCls : btnCls,
                disabled: busyLocal || !version.trim(),
                onClick: onClick,
                children: armed ? 'Confirm set?' : 'Set'
              })
            : null
        ]
      }),
      msg
        ? jsx('div', {
            className: cn('text-xs opacity-80', msg.startsWith('Failed') && 'text-red-300'),
            children: msg
          })
        : null
    ]
  })
}


function ApplySheetToWorker({ sheet, workers, onApplied }) {
  const [sel, setSel] = useState('')
  const [armed, setArmed] = useState(false)
  const [msg, setMsg] = useState('')
  const [busyLocal, setBusyLocal] = useState(false)
  const timer = useRef(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const onClick = async () => {
    if (!sel) return
    if (!armed) {
      setArmed(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setArmed(false), 4000)
      return
    }
    if (timer.current) clearTimeout(timer.current)
    setArmed(false)
    const parts = sel.split(':')
    const farmId = Number(parts[0])
    const workerId = Number(parts[1])
    const target = (workers || []).find(w => w.farmId === farmId && w.id === workerId)
    setBusyLocal(true)
    setMsg('')
    try {
      await post(`/workers/${farmId}/${workerId}/flight-sheet`, { fs_id: Number(sheet.id) })
      setMsg(`Applied to ${target ? (target.name || `worker ${workerId}`) : `worker ${workerId}`}. Its miner restarts on the new sheet.`)
      if (onApplied) onApplied()
    } catch (e) {
      setMsg(`Failed: ${friendlyError(e)}`)
    } finally {
      setBusyLocal(false)
    }
  }

  return jsxs('div', {
    className: 'flex flex-col gap-1.5 border-t border-white/10 pt-2',
    children: [
      jsx('div', { className: sectionTitleCls, children: 'Apply to worker' }),
      jsxs('div', {
        className: 'flex flex-wrap gap-2',
        children: [
          jsx('select', {
            className: inputCls + ' max-w-xs', value: sel,
            'aria-label': `Worker for sheet ${sheet.id}`,
            onChange: e => { setSel(e.target.value); setArmed(false) },
            children: [
              jsx('option', { value: '', children: 'Choose a worker\u2026' }),
              ...(workers || []).map(w =>
                jsx('option', {
                  key: `${w.farmId}:${w.id}`, value: `${w.farmId}:${w.id}`,
                  children: `${w.name || `worker ${w.id}`}${w.farmName ? ` \u00b7 ${w.farmName}` : ''}${w.online ? '' : ' (offline)'}${w.flight_sheet_id != null ? ` \u00b7 now #${w.flight_sheet_id}` : ''}`
                })
              )
            ]
          }),
          jsx('button', {
            type: 'button', className: armed ? dangerBtnCls : btnCls,
            disabled: busyLocal || !sel,
            onClick: onClick,
            children: armed ? 'Confirm apply?' : 'Apply'
          })
        ]
      }),
      msg
        ? jsx('div', {
            className: cn('text-xs opacity-80', msg.startsWith('Failed') && 'text-red-300'),
            children: msg
          })
        : null
    ]
  })
}

function FlightSheetCard({ sheet, controls, onChanged, workers, onApplied }) {
  const wc = sheet.workers_count || 0
  return jsxs('div', {
    className: cardCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-baseline gap-2',
        children: [
          jsx('span', {
            className: 'text-sm font-semibold',
            children: sheet.name || 'Unnamed sheet'
          }),
          jsx('span', { className: 'text-xs opacity-50', children: `#${sheet.id}` }),
          jsx('span', {
            className: 'text-xs opacity-60',
            children: `used by ${wc} worker${wc === 1 ? '' : 's'}`
          })
        ]
      }),
      ...((sheet.items || []).length
        ? sheet.items.map((item, i) =>
            jsxs('div', {
              key: i, className: 'flex flex-col gap-1 text-[13px] opacity-90',
              children: [
                jsx('div', { children: sheetItemLine(item) }),
                jsx(SrbVersionEditor, { sheet, item, controls, onChanged })
              ]
            })
          )
        : [jsx('div', { key: 'none', className: 'text-[13px] opacity-60', children: 'No items reported.' })]),
      controls && workers && workers.length
        ? jsx(ApplySheetToWorker, { sheet, workers, onApplied })
        : null
    ]
  })
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function onlineWorkersRef(list) { return (list || []).filter(w => w.online) }

function HivePage() {
  const [tab, setTab] = useState('overview')
  const [status, setStatus] = useState(null)
  const [farms, setFarms] = useState([])
  const [workersByFarm, setWorkersByFarm] = useState({})
  const [farmSel, setFarmSel] = useState(null)
  const [messages, setMessages] = useState([])
  const [flightSheets, setFlightSheets] = useState([])
  const [flightSheetsLoading, setFlightSheetsLoading] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)
  const [settings, setSettings] = useState(null)
  const [tokenInput, setTokenInput] = useState('')
  const [testResult, setTestResult] = useState('')
  const [loading, setLoading] = useState(true)
  const [reachable, setReachable] = useState(null)
  const [workersErrorByFarm, setWorkersErrorByFarm] = useState({})
  const [search, setSearch] = useState('')
  const [problemsOnly, setProblemsOnly] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [settingsOrig, setSettingsOrig] = useState(null)
  const [nowTick, setNowTick] = useState(new Date())
  const [messagesLoading, setMessagesLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const timer = useRef(null)
  const loadReqRef = useRef(0)
  const msgReqRef = useRef(0)

  const load = useCallback(async (fresh) => {
    const reqId = ++loadReqRef.current
    const isLatest = () => loadReqRef.current === reqId
    try {
      const st = await rest('/status')
      if (!isLatest()) return
      setStatus(st)
      if (!st.configured) {
        setReachable(false)
        return
      }
      const f = await rest(`/farms${fresh ? '?fresh=1' : ''}`)
      if (!isLatest()) return
      const farmList = f.farms || []
      setFarms(farmList)
      try {
        const fsData = await rest(`/flight-sheets${fresh ? '?fresh=1' : ''}`)
        if (isLatest()) setFlightSheets(fsData.flight_sheets || [])
      } catch (_) {
        // Flight sheets are supplementary; the fleet view still loads.
      }
      if (!isLatest()) return
      const byFarm = {}
      const errByFarm = {}
      await Promise.all(
        farmList.map(async farm => {
          try {
            const w = await rest(`/farms/${farm.id}/workers${fresh ? '?fresh=1' : ''}`)
            if (isLatest()) byFarm[farm.id] = w.workers || []
          } catch (e) {
            if (isLatest()) {
              errByFarm[farm.id] = friendlyError(e)
              byFarm[farm.id] = []
            }
          }
        })
      )
      if (!isLatest()) return
      setWorkersByFarm(byFarm)
      setWorkersErrorByFarm(errByFarm)
      setUpdatedAt(new Date())
      setNowTick(new Date())
      setReachable(true)
      setError('')
    } catch (e) {
      if (!isLatest()) return
      setReachable(false)
      setError(friendlyError(e))
    } finally {
      if (isLatest()) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(false)
  }, [load])

  useEffect(() => {
    const iv = setInterval(() => setNowTick(new Date()), 15000)
    return () => clearInterval(iv)
  }, [])

  useEffect(() => {
    if (timer.current) clearInterval(timer.current)
    const secs = (status && status.poll_seconds) || 30
    if (status && status.configured) {
      timer.current = setInterval(() => load(false), secs * 1000)
    }
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [status, load])

  useEffect(() => {
    if (tab === 'settings' && !settings) {
      rest('/settings').then(d => { setSettings(d); setSettingsOrig(d) }).catch(() => {})
    }
  }, [tab, settings])

  const loadMessages = useCallback((farmId) => {
    if (!farmId) {
      setMessages([])
      setMessagesLoading(false)
      return
    }
    const reqId = ++msgReqRef.current
    setMessages([])
    setMessagesLoading(true)
    rest(`/farms/${farmId}/messages`)
      .then(d => { if (msgReqRef.current === reqId) setMessages(d.messages || []) })
      .catch(e => { if (msgReqRef.current === reqId) setError(friendlyError(e)) })
      .finally(() => { if (msgReqRef.current === reqId) setMessagesLoading(false) })
  }, [])

  useEffect(() => {
    if (tab === 'messages') {
      loadMessages(farmSel || (farms[0] && farms[0].id))
    }
  }, [tab, farmSel, farms, loadMessages])

  const loadFlightSheets = useCallback((fresh) => {
    setFlightSheetsLoading(true)
    rest(`/flight-sheets${fresh ? '?fresh=1' : ''}`)
      .then(d => setFlightSheets(d.flight_sheets || []))
      .catch(e => setError(friendlyError(e)))
      .finally(() => setFlightSheetsLoading(false))
  }, [])

  useEffect(() => {
    if (tab === 'flight-sheets') loadFlightSheets(false)
  }, [tab, loadFlightSheets])

  const allWorkers = farms.flatMap(f => (workersByFarm[f.id] || []).map(w => ({ ...w, farmId: f.id, farmName: f.name })))
  const filteredWorkers = allWorkers.filter(w => {
    if (problemsOnly && !(w.problems || []).length) return false
    if (search.trim() && !(w.name || `worker ${w.id}`).toLowerCase().includes(search.trim().toLowerCase())) return false
    return true
  })
  const fleetHashrates = {}
  for (const w of onlineWorkersRef(allWorkers)) {
    for (const h of (w.hashrates || [])) {
      if (!h || h.hash == null) continue
      const key = `${h.algo || ''}|${(h.unit || '').toUpperCase()}`
      if (!fleetHashrates[key]) fleetHashrates[key] = { algo: h.algo, unit: h.unit, hash: 0 }
      fleetHashrates[key].hash += Number(h.hash) || 0
    }
  }
  const onlineWorkers = allWorkers.filter(w => w.online)
  const gpusOnline = onlineWorkers.reduce((n, w) => n + (w.gpus_online || 0), 0)
  const gpusOffline = onlineWorkers.reduce((n, w) => n + (w.gpus_offline || 0), 0)
  const totalPower = onlineWorkers.reduce((n, w) => n + (w.power_draw || 0), 0)
  const problemWorkers = onlineWorkers.filter(w => (w.problems || []).length)

  const settingsDirty = !!(settings && settingsOrig && (
    tokenInput.trim() ||
    String(settings.api_base || '') !== String(settingsOrig.api_base || '') ||
    String(settings.poll_seconds) !== String(settingsOrig.poll_seconds) ||
    !!settings.allow_control !== !!settingsOrig.allow_control
  ))

  const act = async fn => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      host.notify({ kind: 'error', message: friendlyError(e) })
    } finally {
      setBusy(false)
    }
  }

  const onControl = (kind, farmId, worker, action) =>
    act(async () => {
      if (kind === 'miner') await post(`/farms/${farmId}/workers/${worker.id}/miner`, { action })
      if (kind === 'reboot') await post(`/farms/${farmId}/workers/${worker.id}/reboot`, {})
      host.notify({ kind: 'info', message: `${kind === 'miner' ? `Miner ${action}` : 'Reboot'} sent to ${worker.name}` })
      setTimeout(() => load(true), 3000)
    })

  const goToMessages = (farmId) => {
    ++msgReqRef.current
    setMessages([])
    setFarmSel(farmId)
    setTab('messages')
  }

  const saveSettings = () =>
    act(async () => {
      const body = {
        api_base: settings.api_base,
        poll_seconds: Number(settings.poll_seconds) || 30,
        allow_control: !!settings.allow_control
      }
      if (tokenInput.trim()) body.api_token = tokenInput.trim()
      const saved = await post('/settings', body)
      setSettings(saved)
      setSettingsOrig(saved)
      setTokenInput('')
      host.notify({ kind: 'info', message: 'Hive OS settings saved' })
      load(true)
    })

  const clearToken = () =>
    act(async () => {
      const saved = await post('/settings', { api_token: '__clear__' })
      setSettings(saved)
      setSettingsOrig(saved)
      setReachable(false)
      setStatus(prev => prev ? { ...prev, configured: false } : prev)
      host.notify({ kind: 'info', message: 'Hive OS API token cleared' })
    })

  const testConnection = () =>
    act(async () => {
      setTestResult('Testing…')
      try {
        const r = await post('/test', {})
        setReachable(true)
        setTestResult(`Connected — ${r.farms} farm(s) visible`)
      } catch (e) {
        setReachable(false)
        setTestResult(`Failed: ${friendlyError(e)}`)
      }
    })

  const header = jsxs('div', {
    className: 'flex flex-wrap items-center gap-2',
    children: [
      jsx('span', {
        className: `h-2.5 w-2.5 rounded-full ${!status || !status.configured ? 'bg-zinc-500' : reachable === false ? 'bg-red-500' : reachable ? 'bg-emerald-500' : 'bg-zinc-500'}`,
        title: !status || !status.configured ? 'Not configured' : reachable === false ? 'Connection error' : reachable ? 'Connected' : 'Unknown'
      }),
      jsx('div', { className: 'mr-2 text-lg font-semibold', children: 'Hive OS' }),
      ['overview', 'workers', 'messages', 'flight-sheets', 'settings'].map(t =>
        jsx('button', {
          key: t, type: 'button', role: 'tab', 'aria-selected': tab === t, className: tabCls(tab === t),
          onClick: () => setTab(t),
          children: t === 'flight-sheets' ? 'Flight Sheets' : t[0].toUpperCase() + t.slice(1)
        })
      ),
      jsx('span', { className: 'flex-1' }),
      updatedAt
        ? jsx('span', { className: 'text-xs opacity-50', title: updatedAt.toLocaleString(), children: `Updated ${fmtAgo(updatedAt, nowTick)}` })
        : null,
      jsx('button', {
        type: 'button', className: btnCls, disabled: busy || refreshing,
        onClick: async () => {
          setRefreshing(true)
          try { await load(true) } finally { setRefreshing(false) }
        },
        children: refreshing ? 'Refreshing…' : 'Refresh'
      })
    ]
  })

  let body
  if (loading && !status) {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [0, 1, 2, 3].map(i =>
        jsx('div', {
          key: i, className: 'animate-pulse rounded-2xl bg-white/[0.04] p-4',
          children: jsxs('div', {
            className: 'flex flex-col gap-2',
            children: [
              jsx('div', { className: 'h-4 w-1/3 rounded bg-white/[0.08]' }),
              jsx('div', { className: 'h-3 w-2/3 rounded bg-white/[0.06]' }),
              jsx('div', { className: 'h-3 w-1/2 rounded bg-white/[0.06]' })
            ]
          })
        })
      )
    })
  } else if (status && !status.configured && tab !== 'settings') {
    body = jsxs('div', {
      className: cardCls,
      children: [
        jsx('div', { className: 'text-sm font-semibold', children: 'No API token yet' }),
        jsx('div', {
          className: 'text-[13px] opacity-80',
          children:
            'Create a personal API token in your Hive OS account (Settings → Authentication tokens), then paste it on this page’s Settings tab. The token is stored locally with owner-only permissions and is never shown back.'
        }),
        jsx('button', {
          type: 'button', className: primaryBtnCls,
          onClick: () => setTab('settings'),
          children: 'Open Settings'
        })
      ]
    })
  } else if (tab === 'overview') {
    body = jsxs('div', {
      className: 'flex flex-col gap-4',
      children: [
        jsxs('div', {
          className: 'grid grid-cols-2 gap-3 lg:grid-cols-5',
          children: [
            jsx(StatCard, { label: 'Farms', value: String(farms.length) }),
            jsx(StatCard, {
              label: 'Workers online',
              value: `${onlineWorkers.length}/${allWorkers.length}`,
              onClick: () => setTab('workers')
            }),
            jsx(StatCard, {
              label: 'GPUs online',
              value: String(gpusOnline),
              sub: gpusOffline ? `${gpusOffline} offline` : undefined
            }),
            jsx(StatCard, { label: 'Power draw', value: fmtPower(totalPower) }),
            jsx(StatCard, {
              label: 'Rigs with problems',
              onClick: () => { setProblemsOnly(true); setTab('workers') },
              value: String(problemWorkers.length),
              sub: problemWorkers.length
                ? problemWorkers.map(w => w.name).join(', ')
                : 'all clear'
            }),
            ...Object.values(fleetHashrates).map(h =>
              jsx(StatCard, {
                key: `${h.algo || ''}-${h.unit || ''}`,
                label: `Hashrate${(h.coin || h.algo) ? ` · ${h.coin || h.algo}` : ''}`,
                value: fmtHash(h)
              })
            )
          ]
        }),
        !farms.length && !loading
          ? jsx('div', { className: cardCls, children: jsx('div', { className: 'text-sm opacity-70', children: 'No farms reported yet. Add a farm in Hive OS, or check your token on the Settings tab.' }) })
          : null,
        ...farms.map(farm =>
          jsxs('div', {
            key: farm.id, className: 'flex flex-col gap-2',
            children: [
              jsx('div', { className: sectionTitleCls, children: farm.name || `farm ${farm.id}` }),
              workersErrorByFarm[farm.id]
                ? jsx('div', { className: 'rounded-xl bg-red-500/10 p-3 text-[13px] text-red-200', children: `Workers failed to load for this farm: ${workersErrorByFarm[farm.id]}` })
                : !(workersByFarm[farm.id] || []).length
                  ? jsx('div', { className: 'text-sm opacity-60', children: 'No workers reported for this farm.' })
                  : null,
              ...([...(workersByFarm[farm.id] || [])].sort((a, b) => {
                const rank = w => ((w.problems || []).length ? 0 : w.online ? 1 : 2)
                return rank(a) - rank(b)
              }).map(w =>
                jsx(WorkerRow, {
                  key: w.id, worker: w, farmId: farm.id,
                  controls: !!(status && status.allow_control),
                  onControl, onShowMessages: goToMessages, busy,
                  flightSheets, onRefreshWorkers: () => load(true)
                })
              ))
            ]
          })
        )
      ]
    })
  } else if (tab === 'workers') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: 'flex flex-wrap items-center gap-3',
          children: [
            jsx('label', { htmlFor: 'hiveos-worker-search', className: 'text-[13px] font-medium', children: 'Search workers' }),
            jsx('input', {
              id: 'hiveos-worker-search', className: inputCls + ' max-w-xs', type: 'text', value: search,
              placeholder: 'Filter by name…', onChange: e => setSearch(e.target.value)
            }),
            jsxs('label', {
              htmlFor: 'hiveos-problems-only', className: 'flex items-center gap-2 text-[13px]',
              children: [
                jsx('input', {
                  id: 'hiveos-problems-only', type: 'checkbox', checked: problemsOnly,
                  onChange: e => setProblemsOnly(e.target.checked)
                }),
                'Problems only'
              ]
            })
          ]
        }),
        ...(filteredWorkers.length
          ? filteredWorkers.map(w =>
              jsx(WorkerRow, {
                key: `${w.farmId}-${w.id}`, worker: w, farmId: w.farmId,
                controls: !!(status && status.allow_control),
                onControl, onShowMessages: goToMessages, busy,
                flightSheets, onRefreshWorkers: () => load(true)
              })
            )
          : [jsx('div', { key: 'none', className: 'text-sm opacity-60', children: allWorkers.length ? 'No workers match this filter.' : 'No workers reported.' })])
      ]
    })
  } else if (tab === 'messages') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsx('div', {
          className: 'flex flex-wrap gap-2',
          children: farms.map(f =>
            jsx('button', {
              key: f.id, type: 'button',
              className: tabCls((farmSel || (farms[0] && farms[0].id)) === f.id),
              onClick: () => {
                const current = farmSel || (farms[0] && farms[0].id)
                setFarmSel(f.id)
                if (current === f.id) loadMessages(f.id)
              },
              children: f.name || `farm ${f.id}`
            })
          )
        }),
        ...(messages.length
          ? messages.map(m =>
              jsxs('div', {
                key: m.id, className: cardCls,
                children: [
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2',
                    children: [
                      jsx('span', {
                        className: m.type === 'error' ? badgeBad : m.type === 'warning' ? badgeWarn : badgeOff,
                        children: m.type || 'info'
                      }),
                      jsx('span', { className: 'text-[13px] font-medium', children: m.title || '' }),
                      ((m.worker && m.worker.name) || m.worker_name)
                        ? jsx('span', { className: 'text-xs opacity-50', children: (m.worker && m.worker.name) || m.worker_name })
                        : null,
                      jsx('span', { className: 'text-xs opacity-50', title: fmtTime(m.time), children: m.time ? fmtAgo(new Date(m.time * 1000), nowTick) : '' })
                    ]
                  }),
                  m.payload
                    ? jsx('pre', {
                        className: 'max-h-40 overflow-auto whitespace-pre-wrap text-xs opacity-80',
                        children: typeof m.payload === 'string' ? m.payload : JSON.stringify(m.payload, null, 2)
                      })
                    : null
                ]
              })
            )
          : [jsx('div', { key: 'none', className: 'text-sm opacity-60', children: messagesLoading ? 'Loading messages…' : 'No messages.' })])
      ]
    })
  } else if (tab === 'flight-sheets') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: flightSheets.length
        ? flightSheets.map(s =>
            jsx(FlightSheetCard, {
              key: s.id, sheet: s,
              controls: !!(status && status.allow_control),
              onChanged: () => loadFlightSheets(true),
              workers: allWorkers,
              onApplied: () => load(true)
            })
          )
        : [jsx('div', {
            key: 'none', className: 'text-sm opacity-60',
            children: flightSheetsLoading ? 'Loading flight sheets…' : 'No flight sheets reported.'
          })]
    })
  } else if (tab === 'settings') {
    body = settings
      ? jsxs('div', {
          className: cardCls + ' max-w-xl',
          children: [
            jsx('div', { className: sectionTitleCls, children: 'Hive OS API access' }),
            jsxs('label', {
              htmlFor: 'hiveos-api-token', className: 'flex items-center gap-2 text-[13px] font-medium',
              children: [
                'API token',
                settings.api_token_set ? jsx('span', { className: badgeOk, children: 'Token set' }) : null
              ]
            }),
            jsxs('div', {
              className: 'flex gap-2',
              children: [
                jsx('input', {
                  id: 'hiveos-api-token',
                  className: inputCls, type: showToken ? 'text' : 'password', value: tokenInput,
                  placeholder: settings.api_token_set
                    ? 'Token set — paste a new one to replace'
                    : 'Paste your Hive OS API token',
                  onChange: e => setTokenInput(e.target.value)
                }),
                jsx('button', {
                  type: 'button', className: btnCls, onClick: () => setShowToken(v => !v),
                  children: showToken ? 'Hide' : 'Show'
                })
              ]
            }),
            settings.api_token_set
              ? jsx('div', { className: 'text-xs opacity-60', children: 'A token is saved. Paste a new one only to replace it, or use Clear token below.' })
              : null,
            jsx('label', { htmlFor: 'hiveos-api-base', className: 'text-[13px] font-medium', children: 'API base URL' }),
            jsx('input', {
              id: 'hiveos-api-base',
              className: inputCls, type: 'text', value: settings.api_base || '',
              onChange: e => setSettings({ ...settings, api_base: e.target.value })
            }),
            jsx('label', { htmlFor: 'hiveos-poll-seconds', className: 'text-[13px] font-medium', children: 'Dashboard refresh (seconds)' }),
            jsx('input', {
              id: 'hiveos-poll-seconds',
              className: inputCls, type: 'number', value: settings.poll_seconds,
              onChange: e => setSettings({ ...settings, poll_seconds: e.target.value })
            }),
            jsxs('label', {
              htmlFor: 'hiveos-allow-control',
              className: 'flex items-center gap-2 text-[13px]',
              children: [
                jsx('input', {
                  id: 'hiveos-allow-control',
                  type: 'checkbox', checked: !!settings.allow_control,
                  onChange: e => setSettings({ ...settings, allow_control: e.target.checked })
                }),
                'Allow control actions (exec, miner start/stop/restart, reboot)'
              ]
            }),
            jsx('div', {
              className: 'text-xs opacity-60',
              children:
                'Control actions are off by default. Turning this on lets the agent tools and the dashboard buttons change rig state — leave it off for read-only monitoring.'
            }),
            jsxs('div', {
              className: 'flex flex-wrap gap-2 pt-1',
              children: [
                jsx('button', { type: 'button', className: primaryBtnCls, disabled: busy || !settingsDirty, onClick: saveSettings, children: 'Save settings' }),
                jsx('button', { type: 'button', className: btnCls, disabled: busy, onClick: testConnection, children: 'Test connection' }),
                settings.api_token_set
                  ? jsx('button', { type: 'button', className: dangerBtnCls, disabled: busy, onClick: clearToken, children: 'Clear token' })
                  : null
              ]
            }),
            testResult ? jsx('div', { className: cn('text-[13px] opacity-80', testResult.startsWith('Connected') ? 'text-emerald-300' : testResult.startsWith('Failed') ? 'text-red-300' : null), children: testResult }) : null
          ]
        })
      : jsx('div', { className: 'text-sm opacity-60', children: 'Loading settings…' })
  }

  return jsxs('div', {
    className: pageCls,
    children: [
      header,
      error
        ? jsxs('div', {
            role: 'alert',
            className: 'flex flex-wrap items-center gap-2 rounded-xl bg-red-500/10 p-3 text-[13px] text-red-200',
            children: [
              jsx('span', { className: 'flex-1', children: error }),
              jsx('button', { type: 'button', className: btnCls, onClick: () => act(() => load(true)), children: 'Retry' }),
              jsx('button', { type: 'button', className: btnCls, onClick: () => setError(''), children: 'Dismiss' })
            ]
          })
        : null,
      body
    ]
  })
}

export default {
  id: ID,
  name: 'Hive OS',
  register(ctx) {
    CTX = ctx
    try {
      ctx.register({
        id: 'page',
        area: ROUTES_AREA,
        data: { path: '/hiveos' },
        render: () => jsx(HivePage, {})
      })
    } catch (e) {
      console.error('hermes-hiveos: page registration failed', e)
    }
    try {
      ctx.register({
        id: 'nav',
        area: SIDEBAR_NAV_AREA,
        data: { path: '/hiveos', label: 'Hive OS', codicon: 'server' }
      })
    } catch (e) {
      console.error('hermes-hiveos: nav registration failed', e)
    }
  }
}
