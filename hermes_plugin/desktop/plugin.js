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

const pageCls = 'flex h-full flex-col gap-5 overflow-y-auto p-5'
const cardCls = 'flex flex-col gap-2.5 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4 shadow-sm transition'
const statCardCls = 'group flex flex-col gap-1.5 rounded-2xl border border-white/[0.06] bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-4 shadow-sm transition'
const sectionTitleCls = 'text-[11px] font-semibold uppercase tracking-[0.14em] opacity-55'
const btnCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.05] px-3 py-1.5 text-[13px] font-medium transition hover:border-white/[0.12] hover:bg-white/[0.09] disabled:opacity-50'
const primaryBtnCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-[13px] font-medium text-white shadow-sm shadow-indigo-500/20 transition hover:bg-indigo-400 disabled:opacity-50'
const dangerBtnCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-[13px] font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-50'
const inputCls =
  'w-full rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-[13px] outline-none transition placeholder:opacity-40 focus:border-indigo-400/60 focus:bg-white/[0.06]'
const tabCls = active =>
  cn(
    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition',
    active ? 'bg-white/[0.12] text-white shadow-sm' : 'opacity-60 hover:bg-white/[0.05] hover:opacity-100'
  )
const badgeBase = 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium'
const badgeOk = cn(badgeBase, 'bg-emerald-500/15 text-emerald-300')
const badgeOff = cn(badgeBase, 'bg-white/[0.07] opacity-70')
const badgeWarn = cn(badgeBase, 'bg-amber-500/15 text-amber-300')
const badgeBad = cn(badgeBase, 'bg-red-500/15 text-red-300')
const chipCls = 'inline-flex items-center gap-1.5 rounded-lg bg-white/[0.04] px-2 py-1 text-xs'

const ICON_PATHS = {
  dashboard: ['M4 4h7v7H4z', 'M13 4h7v4h-7z', 'M13 10h7v10h-7z', 'M4 13h7v7H4z'],
  server: ['M4 5h16v6H4z', 'M4 13h16v6H4z', 'M7 8h.01', 'M7 16h.01'],
  message: ['M4 5h16v11H9l-5 4z', 'M8 9h8', 'M8 12h5'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5', 'M3 17l9 5 9-5'],
  settings: ['M12 8a4 4 0 100 8 4 4 0 000-8z', 'M19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.4 1a7 7 0 00-2-.9L14 2h-4l-.5 2.6a7 7 0 00-2 .9L5.1 4.5l-2 3.4 2 1.5A7 7 0 005 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.4-1a7 7 0 002 .9L10 22h4l.5-2.6a7 7 0 002-.9l2.4 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z'],
  refresh: ['M20 11a8 8 0 10-2.3 6.3', 'M20 4v7h-7'],
  cpu: ['M9 9h6v6H9z', 'M9 3v3', 'M15 3v3', 'M9 18v3', 'M15 18v3', 'M3 9h3', 'M3 15h3', 'M18 9h3', 'M18 15h3'],
  zap: ['M13 2L4 14h7l-1 8 9-12h-7l1-8z'],
  alert: ['M12 3l9 16H3z', 'M12 9v5', 'M12 17h.01'],
  flame: ['M12 3c2 4 5 5 5 9a5 5 0 11-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3 0-5 1-8z'],
  chevron: ['M9 6l6 6-6 6'],
  search: ['M11 4a7 7 0 100 14 7 7 0 000-14z', 'M20 20l-4-4'],
  clock: ['M12 6v6l4 2', 'M12 3a9 9 0 100 18 9 9 0 000-18z'],
  terminal: ['M5 7l3 3-3 3', 'M11 14h6', 'M4 4h16v16H4z'],
  play: ['M7 5l11 7-11 7z'],
  power: ['M12 3v8', 'M7 6a8 8 0 1010 0'],
  check: ['M5 12l5 5L20 7'],
  coins: ['M4 7h16v10H4z', 'M4 7a2 2 0 012-2h12a2 2 0 012 2', 'M8 12h.01', 'M12 12h4'],
  x: ['M6 6l12 12', 'M18 6L6 18']
}

function Icon({ name, className }) {
  const paths = ICON_PATHS[name] || ICON_PATHS.dashboard
  return jsx('svg', {
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true,
    className: cn('h-4 w-4 shrink-0', className),
    children: paths.map((d, i) => jsx('path', { key: i, d }))
  })
}

const ACCENTS = {
  indigo: { iconBg: 'bg-indigo-500/15 text-indigo-300', bar: 'bg-indigo-400' },
  emerald: { iconBg: 'bg-emerald-500/15 text-emerald-300', bar: 'bg-emerald-400' },
  sky: { iconBg: 'bg-sky-500/15 text-sky-300', bar: 'bg-sky-400' },
  amber: { iconBg: 'bg-amber-500/15 text-amber-300', bar: 'bg-amber-400' },
  red: { iconBg: 'bg-red-500/15 text-red-300', bar: 'bg-red-400' },
  violet: { iconBg: 'bg-violet-500/15 text-violet-300', bar: 'bg-violet-400' }
}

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

function StatCard({ label, value, sub, onClick, accent = 'indigo', icon = 'dashboard', active }) {
  const a = ACCENTS[accent] || ACCENTS.indigo
  const children = [
    jsx('div', {
      className: 'flex items-center justify-between gap-2',
      children: [
        jsx('div', { className: sectionTitleCls, children: label }),
        jsx('span', { className: cn('flex h-7 w-7 items-center justify-center rounded-lg', a.iconBg), children: jsx(Icon, { name: icon, className: 'h-3.5 w-3.5' }) })
      ]
    }),
    jsx('div', { className: 'text-2xl font-semibold leading-none tracking-tight', children: value }),
    sub ? jsx('div', { className: 'truncate text-xs opacity-60', title: typeof sub === 'string' ? sub : undefined, children: sub }) : null
  ]
  if (onClick) {
    return jsxs('button', {
      type: 'button',
      className: cn(statCardCls, 'cursor-pointer text-left hover:-translate-y-0.5 hover:border-white/[0.12] hover:bg-white/[0.06]', active && 'border-white/[0.16] bg-white/[0.07]'),
      onClick,
      children
    })
  }
  return jsxs('div', { className: statCardCls, children })
}

function HealthBar({ online, offline, problems, total }) {
  const totalSafe = Math.max(1, total || 0)
  const healthy = Math.max(0, online - problems)
  const problemPct = Math.min(100, (problems / totalSafe) * 100)
  const onlinePct = Math.min(100 - problemPct, (healthy / totalSafe) * 100)
  const offlinePct = Math.max(0, 100 - problemPct - onlinePct)
  return jsxs('div', {
    className: cardCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center justify-between gap-2',
        children: [
          jsx('div', { className: 'text-sm font-semibold', children: 'Fleet health' }),
          jsxs('div', {
            className: 'flex flex-wrap items-center gap-3 text-xs',
            children: [
              jsxs('span', { className: 'inline-flex items-center gap-1.5', children: [jsx('span', { className: 'h-2 w-2 rounded-full bg-emerald-400' }), `Healthy ${healthy}`] }),
              jsxs('span', { className: 'inline-flex items-center gap-1.5', children: [jsx('span', { className: 'h-2 w-2 rounded-full bg-amber-400' }), `Offline ${offline}`] }),
              jsxs('span', { className: 'inline-flex items-center gap-1.5', children: [jsx('span', { className: 'h-2 w-2 rounded-full bg-red-400' }), `Problems ${problems}`] })
            ]
          })
        ]
      }),
      jsxs('div', {
        className: 'flex h-2 w-full overflow-hidden rounded-full bg-white/[0.06]',
        children: [
          jsx('div', { className: 'h-full bg-emerald-400/80 transition-all', style: { width: `${onlinePct}%` } }),
          jsx('div', { className: 'h-full bg-red-400/85 transition-all', style: { width: `${problemPct}%` } }),
          jsx('div', { className: 'h-full bg-amber-400/50 transition-all', style: { width: `${offlinePct}%` } })
        ]
      })
    ]
  })
}

function EmptyState({ icon = 'dashboard', title, hint, action }) {
  return jsxs('div', {
    className: cn(cardCls, 'items-center justify-center px-6 py-10 text-center'),
    children: [
      jsx('span', { className: 'flex h-11 w-11 items-center justify-center rounded-2xl bg-white/[0.05] opacity-70', children: jsx(Icon, { name: icon, className: 'h-5 w-5' }) }),
      jsx('div', { className: 'text-sm font-semibold', children: title }),
      hint ? jsx('div', { className: 'max-w-md text-[13px] opacity-60', children: hint }) : null,
      action || null
    ]
  })
}

function sheetOptionLabel(s) {
  const first = (s.items || []).find(i => i && (i.coin || i.miner)) || {}
  const parts = [s.name || `Sheet ${s.id}`, first.coin, first.miner].filter(Boolean)
  return parts.join(' · ')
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

  const hasProblems = (w.problems || []).length > 0
  const rowBorder = !w.online
    ? 'border-l-zinc-500/40 opacity-75'
    : hasProblems
      ? 'border-l-red-400/70'
      : 'border-l-emerald-400/60'

  return jsxs('div', {
    className: cn(cardCls, 'gap-2.5 border-l-2 p-4 hover:border-white/[0.1] hover:bg-white/[0.04]', rowBorder),
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx('button', {
            type: 'button', className: cn('flex flex-1 items-center gap-2 text-left text-sm font-semibold', !w.online && 'opacity-80'),
            'aria-expanded': expanded, onClick: toggle,
            title: 'Toggle worker detail',
            children: [
              jsx('span', {
                className: cn('flex h-6 w-6 items-center justify-center rounded-lg bg-white/[0.05] transition', expanded && 'rotate-90 bg-white/[0.1]'),
                children: jsx(Icon, { name: 'chevron', className: 'h-3.5 w-3.5' })
              }),
              w.name || `worker ${w.id}`
            ]
          }),
          jsxs('span', {
            className: w.online ? badgeOk : badgeOff,
            children: [
              jsx('span', { className: cn('h-1.5 w-1.5 rounded-full', w.online ? 'bg-emerald-400' : 'bg-zinc-400') }),
              w.online ? 'Online' : 'Offline'
            ]
          }),
          jsx(ProblemBadges, { problems: w.problems }),
          w.overloaded && !(w.problems || []).includes('overload')
            ? jsx('span', { className: badgeWarn, children: 'Overload' })
            : null
        ]
      }),
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-1.5',
        children: [
          w.gpus_online != null
            ? jsxs('span', {
                className: chipCls,
                children: [
                  jsx(Icon, { name: 'cpu', className: 'h-3.5 w-3.5 opacity-60' }),
                  `${w.gpus_online} online${w.gpus_offline ? ` · ${w.gpus_offline} off` : ''}`
                ]
              })
            : null,
          w.power_draw != null
            ? jsxs('span', {
                className: chipCls,
                children: [jsx(Icon, { name: 'zap', className: 'h-3.5 w-3.5 opacity-60' }), fmtPower(w.power_draw)]
              })
            : null,
          ...(w.hashrates || []).map((h, i) =>
            jsx('span', {
              key: i,
              className: cn(chipCls, 'bg-indigo-500/10 font-mono text-indigo-200'),
              children: fmtHash(h)
            })
          ),
          (w.flight_sheet_label || w.flight_sheet_id != null)
            ? jsxs('span', {
                className: cn(chipCls, 'opacity-80'),
                children: [
                  jsx(Icon, { name: 'layers', className: 'h-3.5 w-3.5 opacity-60' }),
                  `${w.flight_sheet_label || `Sheet ${w.flight_sheet_id}`}${w.flight_sheet_id != null ? ` (#${w.flight_sheet_id})` : ''}`
                ]
              })
            : null
        ]
      }),
      w.gpu_models && w.gpu_models.length
        ? jsx('div', { className: 'truncate text-xs opacity-50', title: w.gpu_models.filter(Boolean).join(', '), children: w.gpu_models.filter(Boolean).join(' · ') })
        : null,
      detailPanel,
      controls
        ? jsxs('div', {
            className: 'flex flex-wrap gap-2 pt-1',
            children: [
              jsx('button', {
                type: 'button', className: btnCls, disabled: busy,
                onClick: () => onControl('miner', farmId, w, 'restart'),
                children: [jsx(Icon, { name: 'play', className: 'h-3.5 w-3.5' }), 'Restart miner']
              }),
              jsx('button', {
                type: 'button', className: dangerBtnCls, disabled: busy,
                onClick: () => {
                  if (window.confirm(`Reboot ${w.name}?`)) onControl('reboot', farmId, w)
                },
                children: [jsx(Icon, { name: 'power', className: 'h-3.5 w-3.5' }), 'Reboot…']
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
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx('span', {
            className: 'flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300',
            children: jsx(Icon, { name: 'layers', className: 'h-4 w-4' })
          }),
          jsx('span', {
            className: 'text-sm font-semibold',
            children: sheet.name || 'Unnamed sheet'
          }),
          jsx('span', { className: 'text-xs opacity-50', children: `#${sheet.id}` }),
          jsxs('span', {
            className: cn(badgeBase, wc ? 'bg-indigo-500/15 text-indigo-300' : 'bg-white/[0.07] opacity-70'),
            children: [`used by ${wc} worker${wc === 1 ? '' : 's'}`]
          })
        ]
      }),
      ...((sheet.items || []).length
        ? sheet.items.map((item, i) =>
            jsxs('div', {
              key: i, className: 'flex flex-col gap-1 rounded-xl bg-white/[0.025] p-2.5',
              children: [
                jsxs('div', {
                  className: 'flex flex-wrap items-center gap-1.5 text-[12px]',
                  children: [
                    item.coin ? jsx('span', { className: cn(badgeBase, 'bg-indigo-500/15 text-indigo-300'), children: item.coin }) : null,
                    item.miner ? jsx('span', { className: cn(badgeBase, 'bg-white/[0.07]'), children: [item.miner, item.miner_alt].filter(Boolean).join(' ') }) : null,
                    item.version ? jsx('span', { className: cn(chipCls, 'font-mono'), children: item.version }) : null,
                    item.pool ? jsx('span', { className: 'truncate opacity-60', title: item.pool, children: item.pool }) : null,
                    item.wallet ? jsx('span', { className: 'opacity-50', children: item.wallet }) : null
                  ]
                }),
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
  const [sortBy, setSortBy] = useState('status')
  const [farmFilter, setFarmFilter] = useState('all')
  const [messageFilter, setMessageFilter] = useState('all')
  const [sheetSearch, setSheetSearch] = useState('')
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
  const rankWorker = w => ((w.problems || []).length ? 0 : w.online ? 1 : 2)
  const hashTotal = w => (w.hashrates || []).reduce((n, h) => n + (Number(h && h.hash) || 0), 0)
  const filteredWorkers = allWorkers
    .filter(w => {
      if (problemsOnly && !(w.problems || []).length) return false
      if (farmFilter !== 'all' && String(w.farmId) !== String(farmFilter)) return false
      if (search.trim() && !(w.name || `worker ${w.id}`).toLowerCase().includes(search.trim().toLowerCase())) return false
      return true
    })
    .sort((a, b) => {
      if (sortBy === 'name') return String(a.name || '').localeCompare(String(b.name || ''))
      if (sortBy === 'power') return (b.power_draw || 0) - (a.power_draw || 0)
      if (sortBy === 'hashrate') return hashTotal(b) - hashTotal(a)
      return rankWorker(a) - rankWorker(b) || String(a.name || '').localeCompare(String(b.name || ''))
    })
  const visibleMessages = messages.filter(m => {
    if (messageFilter === 'all') return true
    const t = String(m.type || 'info').toLowerCase()
    if (messageFilter === 'errors') return t === 'error'
    if (messageFilter === 'warnings') return t === 'warning'
    return t !== 'error' && t !== 'warning'
  })
  const visibleSheets = flightSheets.filter(s => {
    if (!sheetSearch.trim()) return true
    const q = sheetSearch.trim().toLowerCase()
    const hay = [s.name, ...(s.items || []).map(i => [i && i.coin, i && i.miner, i && i.pool].filter(Boolean).join(' '))].filter(Boolean).join(' ').toLowerCase()
    return hay.includes(q)
  })
  const fleetHashrates = {}
  for (const w of onlineWorkersRef(allWorkers)) {
    for (const h of (w.hashrates || [])) {
      if (!h || h.hash == null) continue
      const key = `${h.algo || ''}|${h.coin || ''}|${(h.unit || '').toUpperCase()}`
      if (!fleetHashrates[key]) fleetHashrates[key] = { algo: h.algo, coin: h.coin, unit: h.unit, hash: 0 }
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

  const connState = !status || !status.configured
    ? { label: 'Not configured', dot: 'bg-zinc-400', cls: 'bg-white/[0.06] text-zinc-300' }
    : reachable === false
      ? { label: 'Offline', dot: 'bg-red-400', cls: 'bg-red-500/10 text-red-300' }
      : reachable
        ? { label: 'Live', dot: 'bg-emerald-400', cls: 'bg-emerald-500/10 text-emerald-300' }
        : { label: 'Connecting…', dot: 'bg-amber-400', cls: 'bg-amber-500/10 text-amber-300' }

  const tabs = [
    { id: 'overview', label: 'Overview', icon: 'dashboard' },
    { id: 'workers', label: 'Workers', icon: 'server', count: allWorkers.length },
    { id: 'messages', label: 'Messages', icon: 'message', count: messages.length || null },
    { id: 'flight-sheets', label: 'Flight Sheets', icon: 'layers', count: flightSheets.length || null },
    { id: 'settings', label: 'Settings', icon: 'settings' }
  ]

  const header = jsxs('div', {
    className: 'relative shrink-0 overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-indigo-500/[0.16] via-white/[0.04] to-emerald-500/[0.07] p-4',
    children: [
      jsx('div', { className: 'pointer-events-none absolute -right-10 -top-16 h-44 w-44 rounded-full bg-indigo-500/20 blur-3xl' }),
      jsx('div', { className: 'pointer-events-none absolute -bottom-20 left-1/3 h-40 w-40 rounded-full bg-emerald-500/10 blur-3xl' }),
      jsxs('div', {
        className: 'relative flex flex-wrap items-center gap-3',
        children: [
          jsxs('div', {
            className: 'flex items-center gap-3',
            children: [
              jsx('span', {
                className: 'flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400/90 to-orange-500/90 text-white shadow-lg shadow-orange-500/20',
                children: jsx(Icon, { name: 'flame', className: 'h-5 w-5' })
              }),
              jsxs('div', {
                className: 'flex flex-col',
                children: [
                  jsx('div', { className: 'text-lg font-semibold leading-tight tracking-tight', children: 'Hive OS' }),
                  jsx('div', { className: 'text-[11px] uppercase tracking-[0.16em] opacity-50', children: 'Mining fleet' })
                ]
              })
            ]
          }),
          jsxs('span', {
            className: cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium', connState.cls),
            title: 'Plugin backend connection status',
            children: [
              jsx('span', { className: cn('h-1.5 w-1.5 rounded-full', connState.dot, (reachable && status && status.configured) ? 'animate-pulse' : '') }),
              connState.label
            ]
          }),
          jsx('span', { className: 'flex-1' }),
          updatedAt
            ? jsxs('span', {
                className: 'inline-flex items-center gap-1.5 text-xs opacity-50',
                title: updatedAt.toLocaleString(),
                children: [jsx(Icon, { name: 'clock', className: 'h-3.5 w-3.5' }), `Updated ${fmtAgo(updatedAt, nowTick)}`]
              })
            : null,
          jsx('button', {
            type: 'button', className: btnCls, disabled: busy || refreshing,
            onClick: async () => {
              setRefreshing(true)
              try { await load(true) } finally { setRefreshing(false) }
            },
            children: [
              jsx(Icon, { name: 'refresh', className: cn('h-3.5 w-3.5', refreshing && 'animate-spin') }),
              refreshing ? 'Refreshing…' : 'Refresh'
            ]
          })
        ]
      }),
      jsx('div', {
        className: 'relative mt-4 flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.05] bg-black/10 p-1',
        children: tabs.map(t =>
          jsxs('button', {
            key: t.id, type: 'button', role: 'tab', 'aria-selected': tab === t.id, className: tabCls(tab === t.id),
            onClick: () => setTab(t.id),
            children: [
              jsx(Icon, { name: t.icon, className: 'h-3.5 w-3.5' }),
              t.label,
              t.count != null
                ? jsx('span', { className: 'ml-0.5 rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums', children: String(t.count) })
                : null
            ]
          })
        )
      })
    ]
  })

  let body
  if (loading && !status) {
    body = jsxs('div', {
      className: 'flex flex-col gap-4',
      children: [
        jsx('div', { className: 'grid grid-cols-2 gap-3 lg:grid-cols-5', children: [0, 1, 2, 3, 4].map(i =>
          jsxs('div', {
            key: i, className: 'animate-pulse rounded-2xl border border-white/[0.05] bg-white/[0.03] p-4',
            children: [
              jsx('div', { className: 'mb-3 h-3 w-1/3 rounded bg-white/[0.08]' }),
              jsx('div', { className: 'h-6 w-2/3 rounded bg-white/[0.07]' })
            ]
          })
        ) }),
        [0, 1, 2].map(i =>
          jsx('div', {
            key: i, className: 'animate-pulse rounded-2xl border border-white/[0.05] bg-white/[0.03] p-4',
            children: jsxs('div', {
              className: 'flex flex-col gap-2.5',
              children: [
                jsx('div', { className: 'h-4 w-1/3 rounded bg-white/[0.08]' }),
                jsx('div', { className: 'h-3 w-2/3 rounded bg-white/[0.06]' }),
                jsx('div', { className: 'h-3 w-1/2 rounded bg-white/[0.06]' })
              ]
            })
          })
        )
      ]
    })
  } else if (status && !status.configured && tab !== 'settings') {
    body = jsxs('div', {
      className: cn(cardCls, 'items-center gap-3 px-6 py-10 text-center'),
      children: [
        jsx('span', {
          className: 'flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/90 to-orange-500/90 text-white shadow-lg shadow-orange-500/20',
          children: jsx(Icon, { name: 'flame', className: 'h-6 w-6' })
        }),
        jsx('div', { className: 'text-base font-semibold', children: 'Connect your Hive OS account' }),
        jsx('div', {
          className: 'max-w-lg text-[13px] opacity-70',
          children:
            'Create a personal API token in your Hive OS account (Settings → Authentication tokens), then paste it on this page’s Settings tab. The token is stored locally with owner-only permissions and is never shown back.'
        }),
        jsx('button', {
          type: 'button', className: primaryBtnCls,
          onClick: () => setTab('settings'),
          children: [jsx(Icon, { name: 'settings', className: 'h-3.5 w-3.5' }), 'Open Settings']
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
            jsx(StatCard, { label: 'Farms', value: String(farms.length), accent: 'indigo', icon: 'layers' }),
            jsx(StatCard, {
              label: 'Workers online',
              value: `${onlineWorkers.length}/${allWorkers.length}`,
              accent: 'emerald', icon: 'server',
              onClick: () => setTab('workers')
            }),
            jsx(StatCard, {
              label: 'GPUs online',
              value: String(gpusOnline),
              sub: gpusOffline ? `${gpusOffline} offline` : undefined,
              accent: 'sky', icon: 'cpu'
            }),
            jsx(StatCard, { label: 'Power draw', value: fmtPower(totalPower), accent: 'amber', icon: 'zap' }),
            jsx(StatCard, {
              label: 'Rigs with problems',
              accent: problemWorkers.length ? 'red' : 'emerald',
              icon: 'alert',
              onClick: () => { setProblemsOnly(true); setTab('workers') },
              value: String(problemWorkers.length),
              sub: problemWorkers.length
                ? problemWorkers.map(w => w.name).join(', ')
                : 'all clear'
            }),
            ...Object.values(fleetHashrates).map(h =>
              jsx(StatCard, {
                key: `${h.algo || ''}-${h.coin || ''}-${h.unit || ''}`,
                label: `Hashrate${(h.coin || h.algo) ? ` · ${h.coin || h.algo}` : ''}`,
                value: fmtHash(h),
                accent: 'violet', icon: 'flame'
              })
            )
          ]
        }),
        allWorkers.length
          ? jsx(HealthBar, {
              online: onlineWorkers.length,
              offline: allWorkers.length - onlineWorkers.length,
              problems: problemWorkers.length,
              total: allWorkers.length
            })
          : null,
        !farms.length && !loading
          ? jsx(EmptyState, {
              icon: 'layers', title: 'No farms reported yet',
              hint: 'Add a farm in Hive OS, or check your token on the Settings tab.'
            })
          : null,
        ...farms.map(farm => {
          const farmWorkers = workersByFarm[farm.id] || []
          const farmOnline = farmWorkers.filter(w => w.online).length
          const farmProblems = farmWorkers.filter(w => (w.problems || []).length).length
          return jsxs('div', {
            key: farm.id, className: 'flex flex-col gap-2',
            children: [
              jsxs('div', {
                className: 'flex flex-wrap items-center gap-2 px-1',
                children: [
                  jsx('div', { className: cn(sectionTitleCls, 'text-[12px]'), children: farm.name || `farm ${farm.id}` }),
                  jsx('span', { className: badgeOff, children: `${farmOnline}/${farmWorkers.length} online` }),
                  farmProblems ? jsx('span', { className: badgeBad, children: `${farmProblems} with problems` }) : null
                ]
              }),
              workersErrorByFarm[farm.id]
                ? jsx('div', { className: 'rounded-xl bg-red-500/10 p-3 text-[13px] text-red-200', children: `Workers failed to load for this farm: ${workersErrorByFarm[farm.id]}` })
                : !farmWorkers.length
                  ? jsx('div', { className: 'text-sm opacity-60', children: 'No workers reported for this farm.' })
                  : null,
              ...([...farmWorkers].sort((a, b) => {
                const rank = w => ((w.problems || []).length ? 0 : w.online ? 1 : 2)
                return rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || ''))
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
        })
      ]
    })
  } else if (tab === 'workers') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: cn(cardCls, 'gap-3 p-3'),
          children: [
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2',
              children: [
                jsxs('div', {
                  className: 'relative min-w-[180px] flex-1',
                  children: [
                    jsx(Icon, { name: 'search', className: 'pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-40' }),
                    jsx('input', {
                      id: 'hiveos-worker-search', className: inputCls + ' pl-8', type: 'text', value: search,
                      placeholder: 'Filter by worker name…', 'aria-label': 'Search workers', onChange: e => setSearch(e.target.value)
                    })
                  ]
                }),
                jsxs('select', {
                  className: inputCls + ' w-auto', value: farmFilter,
                  'aria-label': 'Filter by farm',
                  onChange: e => setFarmFilter(e.target.value),
                  children: [
                    jsx('option', { value: 'all', children: 'All farms' }),
                    ...farms.map(f => jsx('option', { key: f.id, value: String(f.id), children: f.name || `farm ${f.id}` }))
                  ]
                }),
                jsxs('select', {
                  className: inputCls + ' w-auto', value: sortBy,
                  'aria-label': 'Sort workers',
                  onChange: e => setSortBy(e.target.value),
                  children: [
                    jsx('option', { value: 'status', children: 'Sort: Status' }),
                    jsx('option', { value: 'name', children: 'Sort: Name' }),
                    jsx('option', { value: 'power', children: 'Sort: Power' }),
                    jsx('option', { value: 'hashrate', children: 'Sort: Hashrate' })
                  ]
                }),
                jsxs('button', {
                  type: 'button',
                  className: cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition',
                    problemsOnly ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-white/[0.06] bg-white/[0.04] opacity-70 hover:opacity-100'
                  ),
                  'aria-pressed': problemsOnly,
                  onClick: () => setProblemsOnly(v => !v),
                  children: [jsx(Icon, { name: 'alert', className: 'h-3.5 w-3.5' }), 'Problems only']
                })
              ]
            }),
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2 text-xs opacity-60',
              children: [
                `${filteredWorkers.length} of ${allWorkers.length} workers`,
                search.trim() || farmFilter !== 'all' || problemsOnly
                  ? jsx('button', {
                      type: 'button', className: 'rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] hover:bg-white/[0.12]',
                      onClick: () => { setSearch(''); setFarmFilter('all'); setProblemsOnly(false) },
                      children: 'Clear filters'
                    })
                  : null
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
          : [jsx(EmptyState, {
              key: 'none', icon: 'server',
              title: allWorkers.length ? 'No workers match this filter' : 'No workers reported',
              hint: allWorkers.length ? 'Try clearing the search, farm filter, or Problems only toggle.' : 'Workers appear here once your farms report them.'
            })])
      ]
    })
  } else if (tab === 'messages') {
    const farmButtons = jsx('div', {
      className: 'flex flex-wrap gap-1.5',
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
    })
    const filterBtn = (id, label, count) =>
      jsxs('button', {
        type: 'button',
        className: cn(
          'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition',
          messageFilter === id ? 'bg-white/[0.12] text-white' : 'opacity-60 hover:bg-white/[0.05] hover:opacity-100'
        ),
        'aria-pressed': messageFilter === id,
        onClick: () => setMessageFilter(id),
        children: [label, jsx('span', { className: 'rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums', children: String(count) })]
      })
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: cn(cardCls, 'gap-3 p-3'),
          children: [
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2',
              children: [
                farmButtons,
                jsx('span', { className: 'flex-1' }),
                jsx('button', {
                  type: 'button', className: btnCls, disabled: messagesLoading,
                  onClick: () => loadMessages(farmSel || (farms[0] && farms[0].id)),
                  children: [jsx(Icon, { name: 'refresh', className: cn('h-3.5 w-3.5', messagesLoading && 'animate-spin') }), 'Reload']
                })
              ]
            }),
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-1 rounded-lg bg-black/10 p-1',
              children: [
                filterBtn('all', 'All', messages.length),
                filterBtn('errors', 'Errors', messages.filter(m => String(m.type || '').toLowerCase() === 'error').length),
                filterBtn('warnings', 'Warnings', messages.filter(m => String(m.type || '').toLowerCase() === 'warning').length),
                filterBtn('info', 'Info', messages.filter(m => !['error', 'warning'].includes(String(m.type || '').toLowerCase())).length)
              ]
            })
          ]
        }),
        ...(visibleMessages.length
          ? visibleMessages.map(m => {
              const t = String(m.type || 'info').toLowerCase()
              const border = t === 'error' ? 'border-l-red-400/70' : t === 'warning' ? 'border-l-amber-400/70' : 'border-l-white/20'
              return jsxs('div', {
                key: m.id, className: cn(cardCls, 'gap-2 border-l-2', border),
                children: [
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2',
                    children: [
                      jsxs('span', {
                        className: t === 'error' ? badgeBad : t === 'warning' ? badgeWarn : badgeOff,
                        children: [
                          jsx('span', { className: cn('h-1.5 w-1.5 rounded-full', t === 'error' ? 'bg-red-400' : t === 'warning' ? 'bg-amber-400' : 'bg-zinc-400') }),
                          m.type || 'info'
                        ]
                      }),
                      jsx('span', { className: 'text-[13px] font-medium', children: m.title || '' }),
                      ((m.worker && m.worker.name) || m.worker_name)
                        ? jsxs('span', { className: cn(chipCls, 'opacity-70'), children: [jsx(Icon, { name: 'server', className: 'h-3 w-3' }), (m.worker && m.worker.name) || m.worker_name] })
                        : null,
                      jsx('span', { className: 'flex-1' }),
                      jsx('span', { className: 'text-xs opacity-50', title: fmtTime(m.time), children: m.time ? fmtAgo(new Date(m.time * 1000), nowTick) : '' })
                    ]
                  }),
                  m.payload
                    ? jsx('pre', {
                        className: 'max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-black/20 p-2.5 font-mono text-xs opacity-80',
                        children: typeof m.payload === 'string' ? m.payload : JSON.stringify(m.payload, null, 2)
                      })
                    : null
                ]
              })
            })
          : [jsx(EmptyState, {
              key: 'none', icon: 'message',
              title: messagesLoading ? 'Loading messages…' : (messages.length ? 'No messages match this filter' : 'No messages'),
              hint: messages.length ? 'Try a different message type.' : 'Exec output and Hive OS notices for this farm land here.'
            })])
      ]
    })
  } else if (tab === 'flight-sheets') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: cn(cardCls, 'flex-row flex-wrap items-center gap-2 p-3'),
          children: [
            jsxs('div', {
              className: 'relative min-w-[200px] flex-1',
              children: [
                jsx(Icon, { name: 'search', className: 'pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-40' }),
                jsx('input', {
                  className: inputCls + ' pl-8', type: 'text', value: sheetSearch,
                  placeholder: 'Filter flight sheets…', 'aria-label': 'Filter flight sheets',
                  onChange: e => setSheetSearch(e.target.value)
                })
              ]
            }),
            jsx('button', {
              type: 'button', className: btnCls, disabled: flightSheetsLoading,
              onClick: () => loadFlightSheets(true),
              children: [jsx(Icon, { name: 'refresh', className: cn('h-3.5 w-3.5', flightSheetsLoading && 'animate-spin') }), 'Reload']
            }),
            jsx('span', { className: 'text-xs opacity-50', children: `${visibleSheets.length} of ${flightSheets.length} sheets` })
          ]
        }),
        ...(visibleSheets.length
          ? visibleSheets.map(s =>
              jsx(FlightSheetCard, {
                key: s.id, sheet: s,
                controls: !!(status && status.allow_control),
                onChanged: () => loadFlightSheets(true),
                workers: allWorkers,
                onApplied: () => load(true)
              })
            )
          : [jsx(EmptyState, {
              key: 'none', icon: 'layers',
              title: flightSheetsLoading ? 'Loading flight sheets…' : (flightSheets.length ? 'No flight sheets match that search' : 'No flight sheets reported'),
              hint: flightSheets.length ? 'Clear the search to see every sheet.' : undefined
            })])
      ]
    })
  } else if (tab === 'settings') {
    body = settings
      ? jsxs('div', {
          className: 'flex max-w-xl flex-col gap-4',
          children: [
            jsxs('div', {
              className: cardCls,
              children: [
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx('span', { className: 'flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300', children: jsx(Icon, { name: 'settings', className: 'h-3.5 w-3.5' }) }),
                    jsx('div', { className: sectionTitleCls, children: 'Hive OS API access' })
                  ]
                }),
                jsxs('label', {
                  htmlFor: 'hiveos-api-token', className: 'flex items-center gap-2 text-[13px] font-medium',
                  children: [
                    'API token',
                    settings.api_token_set ? jsxs('span', { className: badgeOk, children: [jsx(Icon, { name: 'check', className: 'h-3 w-3' }), 'Token set'] }) : null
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
                jsx('label', { htmlFor: 'hiveos-api-base', className: 'mt-1 text-[13px] font-medium', children: 'API base URL' }),
                jsx('input', {
                  id: 'hiveos-api-base',
                  className: inputCls, type: 'text', value: settings.api_base || '',
                  onChange: e => setSettings({ ...settings, api_base: e.target.value })
                })
              ]
            }),
            jsxs('div', {
              className: cardCls,
              children: [
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx('span', { className: 'flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300', children: jsx(Icon, { name: 'clock', className: 'h-3.5 w-3.5' }) }),
                    jsx('div', { className: sectionTitleCls, children: 'Refresh & control' })
                  ]
                }),
                jsx('label', { htmlFor: 'hiveos-poll-seconds', className: 'text-[13px] font-medium', children: 'Dashboard refresh (seconds)' }),
                jsx('input', {
                  id: 'hiveos-poll-seconds',
                  className: inputCls, type: 'number', min: 5, value: settings.poll_seconds,
                  onChange: e => setSettings({ ...settings, poll_seconds: e.target.value })
                }),
                jsxs('label', {
                  htmlFor: 'hiveos-allow-control',
                  className: 'mt-1 flex items-center gap-2 text-[13px] cursor-pointer',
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
                })
              ]
            }),
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2',
              children: [
                jsx('button', { type: 'button', className: primaryBtnCls, disabled: busy || !settingsDirty, onClick: saveSettings, children: [jsx(Icon, { name: 'check', className: 'h-3.5 w-3.5' }), 'Save settings'] }),
                jsx('button', { type: 'button', className: btnCls, disabled: busy, onClick: testConnection, children: [jsx(Icon, { name: 'zap', className: 'h-3.5 w-3.5' }), 'Test connection'] }),
                settings.api_token_set
                  ? jsx('button', { type: 'button', className: dangerBtnCls, disabled: busy, onClick: clearToken, children: [jsx(Icon, { name: 'x', className: 'h-3.5 w-3.5' }), 'Clear token'] })
                  : null
              ]
            }),
            testResult ? jsx('div', { className: cn('text-[13px]', testResult.startsWith('Connected') ? 'text-emerald-300' : testResult.startsWith('Failed') ? 'text-red-300' : 'opacity-80'), children: testResult }) : null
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
            className: 'flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-[13px] text-red-200',
            children: [
              jsx(Icon, { name: 'alert', className: 'h-4 w-4 shrink-0' }),
              jsx('span', { className: 'flex-1', children: error }),
              jsx('button', { type: 'button', className: btnCls, onClick: () => act(() => load(true)), children: [jsx(Icon, { name: 'refresh', className: 'h-3.5 w-3.5' }), 'Retry'] }),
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
        data: { path: '/hiveos', label: 'Hive OS', codicon: 'flame' }
      })
    } catch (e) {
      console.error('hermes-hiveos: nav registration failed', e)
    }
  }
}
