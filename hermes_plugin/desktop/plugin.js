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
 * Only @hermes/plugin-sdk and react imports resolve. The UI uses the
 * native Hermes component kit and theme variables so it matches
 * first-party desktop views.
 */

import {
  host, ROUTES_AREA, SIDEBAR_NAV_AREA, cn,
  Badge, Button, Checkbox, Codicon, ConfirmDialog, EmptyState, Input,
  ListRow, SearchField, SegmentedControl, Select, SelectContent,
  SelectItem, SelectTrigger, SelectValue, Separator, Skeleton,
  StatusDot, Switch, Tabs, TabsList, TabsTrigger, ToggleRow
} from '@hermes/plugin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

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
    return 'No API token saved yet — add one on the Settings tab.'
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
  return 'Something went wrong talking to Hive OS. Try Refresh — if it keeps happening, check the Settings tab.'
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
// Native theme classes
// ---------------------------------------------------------------------------

const pageCls = 'flex h-full min-h-0 flex-col gap-3 p-5 text-(--ui-text-primary)'
const panelCls = 'flex flex-col gap-3 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-4'
const panelTightCls = 'flex flex-col gap-3 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-3'
const toolbarRowCls = 'flex flex-wrap items-center gap-2 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-3'
const subPanelCls = 'flex flex-col gap-1.5 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-secondary) p-3'
const gpuCardCls = 'flex flex-col gap-1 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-secondary) p-2.5'
const msgPanelCls = 'flex flex-col gap-2 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-4 border-l-2'
const workerPanelCls = 'flex flex-col gap-3 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-4 border-l-2'
const sectionTitleCls = 'flex items-center gap-1.5 text-xs font-medium text-(--ui-text-secondary)'
const chipCls = 'inline-flex max-w-full items-center gap-1.5 truncate rounded-md bg-(--ui-bg-tertiary) px-2 py-1 text-xs text-(--ui-text-secondary)'
const fieldLabelCls = 'text-xs font-medium text-(--ui-text-primary)'
const mutedCls = 'text-xs text-(--ui-text-tertiary)'
const accentIcon = {
  indigo: 'text-(--ui-accent)',
  emerald: 'text-(--ui-success)',
  sky: 'text-(--ui-blue)',
  amber: 'text-(--ui-warning)',
  red: 'text-(--ui-danger)',
  violet: 'text-(--ui-purple)'
}

function Glyph({ name, className, size, spinning }) {
  return jsx(Codicon, { name, className: cn('shrink-0', className), size, spinning })
}

function Chip({ icon, children, title, className }) {
  return jsxs('span', {
    className: cn(chipCls, className),
    title: title || (typeof children === 'string' ? children : undefined),
    children: [
      icon ? jsx(Glyph, { name: icon, className: 'opacity-70', size: '0.75rem' }) : null,
      jsx('span', { className: 'truncate', children })
    ]
  })
}

function ProblemBadges({ problems }) {
  if (!problems || !problems.length) return null
  return jsx('span', {
    className: 'inline-flex flex-wrap gap-1',
    children: problems.map(p =>
      jsx(Badge, {
        variant: problemSeverity(p) === 'bad' ? 'destructive' : 'warn',
        size: 'xs',
        children: PROBLEM_LABELS[p] || p
      }, p)
    )
  })
}

function StatCard({ label, value, sub, onClick, accent = 'indigo', icon = 'dashboard', active }) {
  const body = [
    jsxs('div', {
      key: 'head',
      className: 'flex items-center justify-between gap-2',
      children: [
        jsx('span', { className: 'truncate text-[11px] font-medium uppercase tracking-wide text-(--ui-text-tertiary)', children: label }),
        jsx(Glyph, { name: icon, className: accentIcon[accent] || accentIcon.indigo, size: '1rem' })
      ]
    }),
    jsx('div', { key: 'val', className: 'truncate text-xl font-semibold leading-none tracking-tight tabular-nums', children: value }),
    sub ? jsx('div', { key: 'sub', className: 'truncate text-xs text-(--ui-text-tertiary)', title: typeof sub === 'string' ? sub : undefined, children: sub }) : null
  ]
  const cardCls = cn(
    'flex flex-col gap-1.5 rounded-xl border border-(--ui-stroke-secondary) bg-(--ui-bg-card) p-3.5 text-left shadow-none transition',
    active && 'border-(--ui-accent) bg-(--ui-bg-secondary)'
  )
  if (onClick) {
    return jsxs('button', {
      type: 'button',
      className: cn(cardCls, 'cursor-pointer hover:bg-(--ui-bg-secondary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-accent)'),
      onClick,
      children: body
    })
  }
  return jsxs('div', { className: cardCls, children: body })
}

function HealthBar({ online, offline, problems, total }) {
  const totalSafe = Math.max(1, total || 0)
  const healthy = Math.max(0, online - problems)
  const problemPct = Math.min(100, (problems / totalSafe) * 100)
  const onlinePct = Math.min(100 - problemPct, (healthy / totalSafe) * 100)
  const offlinePct = Math.max(0, 100 - problemPct - onlinePct)
  const legend = (tone, label) =>
    jsxs('span', { className: 'inline-flex items-center gap-1.5 text-xs text-(--ui-text-secondary)', children: [jsx(StatusDot, { tone }), label] })
  return jsxs('div', {
    className: panelCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center justify-between gap-2',
        children: [
          jsx('span', { className: 'text-sm font-medium', children: 'Fleet health' }),
          jsxs('div', {
            className: 'flex flex-wrap items-center gap-3',
            children: [
              legend('good', `Healthy ${healthy}`),
              legend('muted', `Offline ${offline}`),
              legend('bad', `Problems ${problems}`)
            ]
          })
        ]
      }),
      jsxs('div', {
        className: 'flex h-2 w-full overflow-hidden rounded-full bg-(--ui-bg-tertiary)',
        children: [
          jsx('div', { className: 'h-full bg-(--ui-success) transition-all', style: { width: `${onlinePct}%` } }),
          jsx('div', { className: 'h-full bg-(--ui-danger) transition-all', style: { width: `${problemPct}%` } }),
          jsx('div', { className: 'h-full bg-(--ui-text-tertiary) opacity-50 transition-all', style: { width: `${offlinePct}%` } })
        ]
      })
    ]
  })
}

function InlineEmpty({ title, description, action }) {
  return jsx('div', {
    className: panelCls,
    children: jsx(EmptyState, { title, description, action })
  })
}

function sheetOptionLabel(s) {
  const first = (s.items || []).find(i => i && (i.coin || i.miner)) || {}
  const parts = [s.name || `Sheet ${s.id}`, first.coin, first.miner].filter(Boolean)
  return parts.join(' · ')
}

function Feedback({ message, busy, onOpenMessages }) {
  if (!message) return null
  const failed = message.startsWith('Failed')
  const sent = message.startsWith('Command sent')
  return jsxs('div', {
    className: cn('flex flex-wrap items-center gap-2 text-xs', failed ? 'text-(--ui-danger)' : 'text-(--ui-text-secondary)'),
    children: [
      jsx(Glyph, { name: failed ? 'error' : 'info', className: failed ? 'text-(--ui-danger)' : 'text-(--ui-text-tertiary)', size: '0.875rem' }),
      jsx('span', { className: 'min-w-0 flex-1', children: message }),
      sent && onOpenMessages
        ? jsx(Button, {
            variant: 'text', size: 'inline',
            onClick: onOpenMessages,
            children: 'Open Messages'
          })
        : null
    ]
  })
}

// ---------------------------------------------------------------------------
// Worker card
// ---------------------------------------------------------------------------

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
  const [rebootOpen, setRebootOpen] = useState(false)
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
        className: 'flex flex-col gap-3 border-t border-(--ui-stroke-tertiary) pt-3',
        children: [
          detailLoading
            ? jsx('div', { className: 'flex items-center gap-2 text-xs text-(--ui-text-tertiary)', children: [jsx(Glyph, { name: 'refresh', spinning: true, size: '0.875rem' }), 'Loading worker detail…'] })
            : null,
          detailError ? jsx('div', { className: 'text-xs text-(--ui-danger)', children: `Detail failed: ${detailError}` }) : null,
          gpuRows.length
            ? jsxs('div', {
                className: 'flex flex-col gap-1.5',
                children: [
                  jsx('div', { className: sectionTitleCls, children: 'GPUs' }),
                  jsx('div', {
                    className: 'grid gap-2 sm:grid-cols-2',
                    children: gpuRows.map((g, i) =>
                      jsxs('div', {
                        className: gpuCardCls,
                        children: [
                          g.model != null ? jsx('div', { className: 'truncate text-xs font-medium', title: String(g.model), children: String(g.model) }) : null,
                          jsxs('div', {
                            className: 'flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-(--ui-text-secondary)',
                            children: [
                              g.temp != null ? jsx('span', { children: `${g.temp}°C` }) : null,
                              g.fan != null ? jsx('span', { children: `fan ${g.fan}` }) : null,
                              g.power != null ? jsx('span', { children: fmtPower(g.power) }) : null,
                              g.hash != null ? jsx('span', { className: 'font-mono', children: fmtHash({ hash: g.hash, unit: 'H' }) }) : null
                            ]
                          })
                        ]
                      }, i)
                    )
                  })
                ]
              })
            : null,
          facts.length
            ? jsxs('div', {
                className: 'flex flex-col gap-1.5',
                children: [
                  jsx('div', { className: sectionTitleCls, children: 'Facts' }),
                  jsx('div', {
                    className: 'grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2',
                    children: facts.map(([k, v]) =>
                      jsxs('div', {
                        className: 'flex min-w-0 items-baseline gap-1.5',
                        children: [
                          jsx('span', { className: 'shrink-0 text-(--ui-text-tertiary)', children: `${FACT_LABELS[k] || k}:` }),
                          jsx('span', { className: 'min-w-0 truncate', title: v, children: v })
                        ]
                      }, k)
                    )
                  })
                ]
              })
            : null,
          !detailLoading && !detailError && !gpuRows.length && !facts.length
            ? jsx('div', { className: mutedCls, children: 'No GPU detail reported.' })
            : null
        ]
      })
    : null

  const execConsole = controls
    ? jsxs('div', {
        className: 'flex flex-col gap-2 border-t border-(--ui-stroke-tertiary) pt-3',
        children: [
          jsx('div', { className: sectionTitleCls, children: 'Quick commands' }),
          jsx('div', {
            className: 'flex flex-wrap gap-1.5',
            children: PRESET_COMMANDS.map(pc =>
              jsx(Button, {
                type: 'button', variant: 'secondary', size: 'xs',
                disabled: execBusy || busy, title: pc.cmd,
                onClick: () => runPreset(pc),
                children: pc.label
              }, pc.cmd)
            )
          }),
          jsxs('div', {
            className: 'flex flex-wrap gap-2',
            children: [
              jsx(Input, {
                className: 'min-w-[180px] flex-1',
                type: 'text', value: cmd,
                placeholder: 'Custom shell command (advanced)…',
                'aria-label': `Exec command for ${w.name || w.id}`,
                onChange: e => setCmd(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter' && !execBusy && cmd.trim()) runExec() }
              }),
              jsx(Button, {
                type: 'button', variant: 'secondary', size: 'sm',
                disabled: execBusy || busy || !cmd.trim(),
                loading: execBusy && !!cmd.trim(),
                onClick: runExec,
                children: 'Run'
              })
            ]
          }),
          jsx(Feedback, { message: execMsg, onOpenMessages: () => onShowMessages && onShowMessages(farmId) })
        ]
      })
    : null

  const fsControls = controls && flightSheets && flightSheets.length
    ? jsxs('div', {
        className: 'flex flex-col gap-2 border-t border-(--ui-stroke-tertiary) pt-3',
        children: [
          jsx('div', { className: sectionTitleCls, children: 'Flight sheet' }),
          jsxs('div', {
            className: 'flex flex-wrap items-center gap-2',
            children: [
              jsxs(Select, {
                value: fsSel || undefined,
                onValueChange: v => { setFsSel(v); setFsArmed(false) },
                children: [
                  jsx(SelectTrigger, {
                    className: 'min-w-[200px] max-w-xs flex-1',
                    'aria-label': `Flight sheet for ${w.name || w.id}`,
                    children: jsx(SelectValue, { placeholder: 'Choose a flight sheet…' })
                  }),
                  jsx(SelectContent, {
                    children: flightSheets.map(s =>
                      jsx(SelectItem, { value: String(s.id), children: sheetOptionLabel(s) }, s.id)
                    )
                  })
                ]
              }),
              jsx(Button, {
                type: 'button',
                variant: fsArmed ? 'destructiveOutline' : 'secondary',
                size: 'sm',
                disabled: fsBusy || busy || !fsSel,
                loading: fsBusy,
                onClick: applyFlightSheetClick,
                children: fsArmed ? 'Confirm apply?' : 'Apply'
              })
            ]
          }),
          jsx(Feedback, { message: fsMsg })
        ]
      })
    : null

  const hasProblems = (w.problems || []).length > 0
  const borderColor = !w.online
    ? 'var(--ui-text-tertiary)'
    : hasProblems
      ? 'var(--ui-danger)'
      : 'var(--ui-success)'

  return jsxs('div', {
    className: cn(workerPanelCls, !w.online && 'opacity-80'),
    style: { borderLeftColor: borderColor },
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsxs(Button, {
            type: 'button', variant: 'ghost', size: 'sm',
            className: 'min-w-0 flex-1 justify-start gap-1.5 px-1 text-sm font-semibold',
            'aria-expanded': expanded, onClick: toggle,
            title: 'Toggle worker detail',
            children: [
              jsx(Glyph, { name: 'chevron-right', className: cn('transition-transform', expanded && 'rotate-90'), size: '0.875rem' }),
              jsx('span', { className: 'truncate', children: w.name || `worker ${w.id}` })
            ]
          }),
          jsxs(Badge, {
            variant: w.online ? 'success' : 'muted',
            children: [jsx(StatusDot, { tone: w.online ? 'good' : 'muted' }), w.online ? 'Online' : 'Offline']
          }),
          jsx(ProblemBadges, { problems: w.problems }),
          w.overloaded && !(w.problems || []).some(p => p === 'overload' || p === 'overloaded')
            ? jsx(Badge, { variant: 'warn', children: 'Overload' })
            : null
        ]
      }),
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-1.5',
        children: [
          w.gpus_online != null
            ? jsx(Chip, {
                icon: 'circuit-board',
                children: `${w.gpus_online} online${w.gpus_offline ? ` · ${w.gpus_offline} off` : ''}`
              })
            : null,
          w.power_draw != null
            ? jsx(Chip, { icon: 'zap', children: fmtPower(w.power_draw) })
            : null,
          ...(w.hashrates || []).map((h, i) =>
            jsx(Chip, {
              icon: 'pulse',
              className: 'font-mono text-(--ui-accent)',
              children: fmtHash(h)
            }, i)
          ),
          (w.flight_sheet_label || w.flight_sheet_id != null)
            ? jsx(Chip, {
                icon: 'layers',
                children: `${w.flight_sheet_label || `Sheet ${w.flight_sheet_id}`}${w.flight_sheet_id != null ? ` (#${w.flight_sheet_id})` : ''}`
              })
            : null
        ]
      }),
      w.gpu_models && w.gpu_models.length
        ? jsx('div', {
            className: 'truncate text-xs text-(--ui-text-tertiary)',
            title: w.gpu_models.filter(Boolean).join(', '),
            children: w.gpu_models.filter(Boolean).join(' · ')
          })
        : null,
      detailPanel,
      controls
        ? jsxs('div', {
            className: 'flex flex-wrap gap-2 border-t border-(--ui-stroke-tertiary) pt-3',
            children: [
              jsxs(Button, {
                type: 'button', variant: 'secondary', size: 'sm', disabled: busy,
                onClick: () => { onControl('miner', farmId, w, 'restart').catch(() => {}) },
                children: [jsx(Glyph, { name: 'debug-restart', size: '0.875rem' }), 'Restart miner']
              }),
              jsxs(Button, {
                type: 'button', variant: 'destructiveOutline', size: 'sm', disabled: busy,
                onClick: () => setRebootOpen(true),
                children: [jsx(Glyph, { name: 'power', size: '0.875rem' }), 'Reboot…']
              })
            ]
          })
        : null,
      fsControls,
      execConsole,
      jsx(ConfirmDialog, {
        open: rebootOpen,
        onClose: () => setRebootOpen(false),
        title: `Reboot ${w.name || `worker ${w.id}`}?`,
        description: 'The rig goes offline while it restarts, and its miner comes back up on the current flight sheet.',
        confirmLabel: 'Reboot',
        busyLabel: 'Rebooting…',
        doneLabel: 'Sent',
        destructive: true,
        onConfirm: () => onControl('reboot', farmId, w)
      })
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
    className: 'flex flex-col gap-1.5 pt-2',
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx(Input, {
            className: 'max-w-[180px] font-mono',
            type: 'text', value: version,
            'aria-label': `SRBMiner version for sheet ${sheet.id}`,
            placeholder: 'SRBMiner version…',
            onChange: e => { setVersion(e.target.value); setArmed(false) }
          }),
          controls
            ? jsx(Button, {
                type: 'button',
                variant: armed ? 'destructiveOutline' : 'secondary',
                size: 'sm',
                disabled: busyLocal || !version.trim(),
                loading: busyLocal,
                onClick: onClick,
                children: armed ? 'Confirm set?' : 'Set'
              })
            : null
        ]
      }),
      jsx(Feedback, { message: msg })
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
    className: 'flex flex-col gap-2 border-t border-(--ui-stroke-tertiary) pt-3',
    children: [
      jsx('div', { className: sectionTitleCls, children: 'Apply to worker' }),
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsxs(Select, {
            value: sel || undefined,
            onValueChange: v => { setSel(v); setArmed(false) },
            children: [
              jsx(SelectTrigger, {
                className: 'min-w-[200px] max-w-md flex-1',
                'aria-label': `Worker for sheet ${sheet.id}`,
                children: jsx(SelectValue, { placeholder: 'Choose a worker…' })
              }),
              jsx(SelectContent, {
                children: (workers || []).map(w =>
                  jsx(SelectItem, {
                    value: `${w.farmId}:${w.id}`,
                    children: `${w.name || `worker ${w.id}`}${w.farmName ? ` · ${w.farmName}` : ''}${w.online ? '' : ' (offline)'}${w.flight_sheet_id != null ? ` · now #${w.flight_sheet_id}` : ''}`
                  }, `${w.farmId}:${w.id}`)
                )
              })
            ]
          }),
          jsx(Button, {
            type: 'button',
            variant: armed ? 'destructiveOutline' : 'secondary',
            size: 'sm',
            disabled: busyLocal || !sel,
            loading: busyLocal,
            onClick: onClick,
            children: armed ? 'Confirm apply?' : 'Apply'
          })
        ]
      }),
      jsx(Feedback, { message: msg })
    ]
  })
}

function FlightSheetCard({ sheet, controls, onChanged, workers, onApplied }) {
  const wc = sheet.workers_count || 0
  return jsxs('div', {
    className: panelCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx('span', {
            className: 'flex size-8 shrink-0 items-center justify-center rounded-md bg-(--ui-bg-tertiary) text-(--ui-purple)',
            children: jsx(Glyph, { name: 'layers', size: '1rem' })
          }),
          jsx('span', { className: 'text-sm font-semibold', children: sheet.name || 'Unnamed sheet' }),
          jsx('span', { className: 'text-xs text-(--ui-text-tertiary)', children: `#${sheet.id}` }),
          jsx(Badge, {
            variant: wc ? 'default' : 'muted',
            children: `used by ${wc} worker${wc === 1 ? '' : 's'}`
          })
        ]
      }),
      ...((sheet.items || []).length
        ? sheet.items.map((item, i) =>
            jsxs('div', {
              key: i, className: subPanelCls,
              children: [
                jsxs('div', {
                  className: 'flex flex-wrap items-center gap-1.5 text-xs',
                  children: [
                    item.coin ? jsx(Badge, { variant: 'default', children: item.coin }) : null,
                    item.miner ? jsx(Badge, { variant: 'muted', children: [item.miner, item.miner_alt].filter(Boolean).join(' ') }) : null,
                    item.version ? jsx('span', { className: 'font-mono text-[11px] text-(--ui-text-secondary)', children: item.version }) : null,
                    item.pool ? jsx('span', { className: 'min-w-0 flex-1 truncate text-(--ui-text-secondary)', title: item.pool, children: item.pool }) : null,
                    item.wallet ? jsx('span', { className: 'truncate text-(--ui-text-tertiary)', title: item.wallet, children: item.wallet }) : null
                  ]
                }),
                jsx(SrbVersionEditor, { sheet, item, controls, onChanged })
              ]
            })
          )
        : [jsx('div', { key: 'none', className: mutedCls, children: 'No items reported.' })]),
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
  const [testing, setTesting] = useState(false)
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
  const [clearOpen, setClearOpen] = useState(false)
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
      rest('/settings')
        .then(d => { setSettings(d); setSettingsOrig(d) })
        .catch(e => setError(friendlyError(e)))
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
      const msg = friendlyError(e)
      host.notify({ kind: 'error', message: msg })
    } finally {
      setBusy(false)
    }
  }

  const onControl = async (kind, farmId, worker, action) => {
    setBusy(true)
    try {
      if (kind === 'miner') await post(`/farms/${farmId}/workers/${worker.id}/miner`, { action })
      if (kind === 'reboot') await post(`/farms/${farmId}/workers/${worker.id}/reboot`, {})
      host.notify({ kind: 'info', message: `${kind === 'miner' ? `Miner ${action}` : 'Reboot'} sent to ${worker.name}` })
      setTimeout(() => load(true), 3000)
    } catch (e) {
      const msg = friendlyError(e)
      host.notify({ kind: 'error', message: msg })
      throw new Error(msg)
    } finally {
      setBusy(false)
    }
  }

  const goToMessages = (farmId) => {
    ++msgReqRef.current
    setMessages([])
    setFarmSel(farmId)
    setTab('messages')
  }

  const updateSettings = patch => {
    setSettings(prev => prev ? { ...prev, ...patch } : prev)
    setTestResult('')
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
      setTestResult('')
      host.notify({ kind: 'info', message: 'Hive OS settings saved' })
      load(true)
    })

  const clearTokenNow = async () => {
    setTestResult('')
    try {
      const saved = await post('/settings', { api_token: '__clear__' })
      setSettings(saved)
      setSettingsOrig(saved)
      setReachable(false)
      setStatus(prev => prev ? { ...prev, configured: false } : prev)
      host.notify({ kind: 'info', message: 'Hive OS API token cleared' })
    } catch (e) {
      throw new Error(friendlyError(e))
    }
  }

  const testConnection = async () => {
    setTesting(true)
    setTestResult('')
    try {
      const r = await post('/test', {})
      setReachable(true)
      setTestResult(`Connected — ${r.farms} farm(s) visible`)
    } catch (e) {
      setReachable(false)
      setTestResult(`Failed: ${friendlyError(e)}`)
    } finally {
      setTesting(false)
    }
  }

  const connState = !status || !status.configured
    ? { label: 'Not configured', badge: 'muted', dot: 'muted' }
    : reachable === false
      ? { label: 'Offline', badge: 'destructive', dot: 'bad' }
      : reachable
        ? { label: 'Live', badge: 'success', dot: 'good' }
        : { label: 'Connecting…', badge: 'warn', dot: 'warn' }

  const tabs = [
    { id: 'overview', label: 'Overview', icon: 'dashboard' },
    { id: 'workers', label: 'Workers', icon: 'server-process', count: allWorkers.length },
    { id: 'messages', label: 'Messages', icon: 'comment-discussion', count: messages.length || null },
    { id: 'flight-sheets', label: 'Flight Sheets', icon: 'layers', count: flightSheets.length || null },
    { id: 'settings', label: 'Settings', icon: 'settings-gear' }
  ]

  const errorBanner = error
    ? jsxs('div', {
        role: 'alert',
        className: 'flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive',
        children: [
          jsx(Glyph, { name: 'error', size: '1rem' }),
          jsx('span', { className: 'min-w-0 flex-1', children: error }),
          jsxs(Button, {
            type: 'button', variant: 'secondary', size: 'xs',
            onClick: () => act(() => load(true)),
            children: [jsx(Glyph, { name: 'refresh', spinning: busy, size: '0.75rem' }), 'Retry']
          }),
          jsx(Button, {
            type: 'button', variant: 'ghost', size: 'xs',
            onClick: () => setError(''),
            children: 'Dismiss'
          })
        ]
      })
    : null

  let body
  if (loading && !status) {
    body = jsxs('div', {
      className: 'flex flex-col gap-4',
      children: [
        jsx('div', { className: 'grid grid-cols-2 gap-3 lg:grid-cols-5', children: [0, 1, 2, 3, 4].map(i =>
          jsxs('div', { className: panelCls, children: [jsx(Skeleton, { className: 'h-3 w-20' }), jsx(Skeleton, { className: 'h-6 w-28' }), jsx(Skeleton, { className: 'h-2.5 w-16' })] }, i)
        ) }),
        jsx(Skeleton, { className: 'h-16 w-full' }),
        jsx(Skeleton, { className: 'h-28 w-full' }),
        jsx(Skeleton, { className: 'h-28 w-full' })
      ]
    })
  } else if (status && !status.configured && tab !== 'settings') {
    body = jsx('div', {
      className: panelCls,
      children: jsx(EmptyState, {
        title: 'Connect your Hive OS account',
        description: 'Create a personal API token in your Hive OS account (Settings → Authentication tokens), then paste it on this page’s Settings tab. The token is stored locally with owner-only permissions and is never shown back.',
        action: jsxs(Button, {
          type: 'button', variant: 'default',
          onClick: () => setTab('settings'),
          children: [jsx(Glyph, { name: 'settings-gear', size: '0.875rem' }), 'Open Settings']
        })
      })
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
              accent: 'emerald', icon: 'server-process',
              onClick: () => setTab('workers')
            }),
            jsx(StatCard, {
              label: 'GPUs online',
              value: String(gpusOnline),
              sub: gpusOffline ? `${gpusOffline} offline` : undefined,
              accent: 'sky', icon: 'circuit-board'
            }),
            jsx(StatCard, { label: 'Power draw', value: fmtPower(totalPower), accent: 'amber', icon: 'zap' }),
            jsx(StatCard, {
              label: 'Rigs with problems',
              accent: problemWorkers.length ? 'red' : 'emerald',
              icon: 'warning',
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
                accent: 'violet', icon: 'pulse'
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
          ? jsx(InlineEmpty, {
              title: 'No farms reported yet',
              description: 'Add a farm in Hive OS, or check your token on the Settings tab.'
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
                className: 'flex flex-wrap items-center gap-2 px-0.5',
                children: [
                  jsx('div', { className: 'text-xs font-semibold uppercase tracking-wide text-(--ui-text-secondary)', children: farm.name || `farm ${farm.id}` }),
                  jsx(Badge, { variant: 'muted', size: 'xs', children: `${farmOnline}/${farmWorkers.length} online` }),
                  farmProblems ? jsx(Badge, { variant: 'destructive', size: 'xs', children: `${farmProblems} with problems` }) : null
                ]
              }),
              workersErrorByFarm[farm.id]
                ? jsxs('div', {
                    className: 'flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive',
                    children: [jsx(Glyph, { name: 'error', size: '0.875rem' }), `Workers failed to load for this farm: ${workersErrorByFarm[farm.id]}`]
                  })
                : !farmWorkers.length
                  ? jsx('div', { className: mutedCls, children: 'No workers reported for this farm.' })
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
                }, w.id)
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
          className: panelTightCls,
          children: [
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2',
              children: [
                jsx(SearchField, {
                  placeholder: 'Filter by worker name…',
                  'aria-label': 'Search workers',
                  value: search,
                  onChange: setSearch,
                  variant: 'box',
                  escapeClears: true,
                  containerClassName: 'min-w-[200px] flex-1'
                }),
                jsxs(Select, {
                  value: farmFilter,
                  onValueChange: setFarmFilter,
                  children: [
                    jsx(SelectTrigger, { className: 'w-[150px]', 'aria-label': 'Filter by farm', children: jsx(SelectValue, {}) }),
                    jsxs(SelectContent, {
                      children: [
                        jsx(SelectItem, { value: 'all', children: 'All farms' }),
                        ...farms.map(f => jsx(SelectItem, { value: String(f.id), children: f.name || `farm ${f.id}` }, f.id))
                      ]
                    })
                  ]
                }),
                jsxs(Select, {
                  value: sortBy,
                  onValueChange: setSortBy,
                  children: [
                    jsx(SelectTrigger, { className: 'w-[140px]', 'aria-label': 'Sort workers', children: jsx(SelectValue, {}) }),
                    jsxs(SelectContent, {
                      children: [
                        jsx(SelectItem, { value: 'status', children: 'Sort: Status' }),
                        jsx(SelectItem, { value: 'name', children: 'Sort: Name' }),
                        jsx(SelectItem, { value: 'power', children: 'Sort: Power' }),
                        jsx(SelectItem, { value: 'hashrate', children: 'Sort: Hashrate' })
                      ]
                    })
                  ]
                }),
                jsxs('label', {
                  className: 'inline-flex cursor-pointer select-none items-center gap-2 text-xs text-(--ui-text-primary)',
                  children: [
                    jsx(Checkbox, { checked: problemsOnly, onCheckedChange: v => setProblemsOnly(!!v), 'aria-label': 'Problems only' }),
                    jsx(Glyph, { name: 'warning', size: '0.875rem' }),
                    'Problems only'
                  ]
                })
              ]
            }),
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2 text-xs text-(--ui-text-tertiary)',
              children: [
                `${filteredWorkers.length} of ${allWorkers.length} workers`,
                search.trim() || farmFilter !== 'all' || problemsOnly
                  ? jsx(Button, {
                      type: 'button', variant: 'text', size: 'inline',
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
              }, `${w.farmId}-${w.id}`)
            )
          : [jsx(InlineEmpty, {
              key: 'none',
              title: allWorkers.length ? 'No workers match this filter' : 'No workers reported',
              description: allWorkers.length ? 'Try clearing the search, farm filter, or Problems only toggle.' : 'Workers appear here once your farms report them.'
            })])
      ]
    })
  } else if (tab === 'messages') {
    const currentFarmId = farmSel || (farms[0] && farms[0].id)
    const errorCount = messages.filter(m => String(m.type || '').toLowerCase() === 'error').length
    const warningCount = messages.filter(m => String(m.type || '').toLowerCase() === 'warning').length
    const infoCount = messages.filter(m => !['error', 'warning'].includes(String(m.type || '').toLowerCase())).length
    const msgOptions = [
      { id: 'all', label: `All ${messages.length}` },
      { id: 'errors', label: `Errors ${errorCount}` },
      { id: 'warnings', label: `Warnings ${warningCount}` },
      { id: 'info', label: `Info ${infoCount}` }
    ]
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: panelTightCls,
          children: [
            jsxs('div', {
              className: 'flex flex-wrap items-center gap-2',
              children: [
                jsxs(Select, {
                  value: currentFarmId != null ? String(currentFarmId) : undefined,
                  onValueChange: v => {
                    const f = farms.find(x => String(x.id) === v)
                    if (f) {
                      const current = currentFarmId
                      setFarmSel(f.id)
                      if (current === f.id) loadMessages(f.id)
                    }
                  },
                  children: [
                    jsx(SelectTrigger, { className: 'min-w-[180px]', 'aria-label': 'Messages farm', children: jsx(SelectValue, { placeholder: 'Choose a farm…' }) }),
                    jsx(SelectContent, {
                      children: farms.map(f => jsx(SelectItem, { value: String(f.id), children: f.name || `farm ${f.id}` }, f.id))
                    })
                  ]
                }),
                jsx('span', { className: 'flex-1' }),
                jsxs(Button, {
                  type: 'button', variant: 'secondary', size: 'sm',
                  disabled: messagesLoading, loading: messagesLoading,
                  onClick: () => loadMessages(currentFarmId),
                  children: [jsx(Glyph, { name: 'refresh', size: '0.875rem' }), 'Reload']
                })
              ]
            }),
            jsx(SegmentedControl, {
              options: msgOptions,
              value: messageFilter,
              onChange: setMessageFilter,
              sizing: 'content',
              className: 'flex-wrap'
            })
          ]
        }),
        ...(visibleMessages.length
          ? visibleMessages.map(m => {
              const t = String(m.type || 'info').toLowerCase()
              const color = t === 'error' ? 'var(--ui-danger)' : t === 'warning' ? 'var(--ui-warning)' : 'var(--ui-stroke-secondary)'
              return jsxs('div', {
                key: m.id, className: msgPanelCls, style: { borderLeftColor: color },
                children: [
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2',
                    children: [
                      jsxs(Badge, {
                        variant: t === 'error' ? 'destructive' : t === 'warning' ? 'warn' : 'muted',
                        children: [jsx(StatusDot, { tone: t === 'error' ? 'bad' : t === 'warning' ? 'warn' : 'muted' }), m.type || 'info']
                      }),
                      jsx('span', { className: 'text-sm font-medium', children: m.title || '' }),
                      ((m.worker && m.worker.name) || m.worker_name)
                        ? jsx(Chip, { icon: 'server-process', children: (m.worker && m.worker.name) || m.worker_name })
                        : null,
                      jsx('span', { className: 'flex-1' }),
                      jsx('span', { className: 'text-xs text-(--ui-text-tertiary)', title: fmtTime(m.time), children: m.time ? fmtAgo(new Date(m.time * 1000), nowTick) : '' })
                    ]
                  }),
                  m.payload
                    ? jsx('pre', {
                        className: 'max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-(--ui-bg-secondary) p-2.5 font-mono text-[11px] leading-relaxed text-(--ui-text-secondary)',
                        children: typeof m.payload === 'string' ? m.payload : JSON.stringify(m.payload, null, 2)
                      })
                    : null
                ]
              })
            })
          : [jsx(InlineEmpty, {
              key: 'none',
              title: messagesLoading ? 'Loading messages…' : (messages.length ? 'No messages match this filter' : 'No messages'),
              description: messages.length ? 'Try a different message type.' : 'Exec output and Hive OS notices for this farm land here.'
            })])
      ]
    })
  } else if (tab === 'flight-sheets') {
    body = jsxs('div', {
      className: 'flex flex-col gap-3',
      children: [
        jsxs('div', {
          className: toolbarRowCls,
          children: [
            jsx(SearchField, {
              placeholder: 'Filter flight sheets…',
              'aria-label': 'Filter flight sheets',
              value: sheetSearch,
              onChange: setSheetSearch,
              variant: 'box',
              escapeClears: true,
              containerClassName: 'min-w-[200px] flex-1'
            }),
            jsxs(Button, {
              type: 'button', variant: 'secondary', size: 'sm',
              disabled: flightSheetsLoading, loading: flightSheetsLoading,
              onClick: () => loadFlightSheets(true),
              children: [jsx(Glyph, { name: 'refresh', size: '0.875rem' }), 'Reload']
            }),
            jsx('span', { className: mutedCls, children: `${visibleSheets.length} of ${flightSheets.length} sheets` })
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
              }, s.id)
            )
          : [jsx(InlineEmpty, {
              key: 'none',
              title: flightSheetsLoading ? 'Loading flight sheets…' : (flightSheets.length ? 'No flight sheets match that search' : 'No flight sheets reported'),
              description: flightSheets.length ? 'Clear the search to see every sheet.' : undefined
            })])
      ]
    })
  } else if (tab === 'settings') {
    body = settings
      ? jsxs('div', {
          className: 'flex max-w-2xl flex-col gap-4',
          children: [
            jsxs('section', {
              className: panelCls,
              children: [
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx('span', {
                      className: 'flex size-7 items-center justify-center rounded-md bg-(--ui-bg-tertiary) text-(--ui-accent)',
                      children: jsx(Glyph, { name: 'shield', size: '0.875rem' })
                    }),
                    jsx('span', { className: 'text-sm font-medium', children: 'Hive OS API access' }),
                    settings.api_token_set
                      ? jsx(Badge, { variant: 'success', children: [jsx(Glyph, { name: 'check', size: '0.75rem' }), 'Token set'] })
                      : jsx(Badge, { variant: 'muted', children: 'No token' })
                  ]
                }),
                jsx(Separator, {}),
                jsx(ListRow, {
                  title: 'API token',
                  description: settings.api_token_set
                    ? 'A token is saved. Paste a new one only to replace it, or use Clear token below.'
                    : 'Paste a personal token from Hive OS → Settings → Authentication tokens.',
                  action: jsxs('div', {
                    className: 'flex w-full flex-wrap items-center gap-2',
                    children: [
                      jsx(Input, {
                        id: 'hiveos-api-token',
                        className: 'min-w-[180px] flex-1',
                        type: showToken ? 'text' : 'password',
                        value: tokenInput,
                        placeholder: settings.api_token_set ? 'Paste a new token to replace' : 'Paste your Hive OS API token',
                        onChange: e => { setTokenInput(e.target.value); setTestResult('') }
                      }),
                      jsxs(Button, {
                        type: 'button', variant: 'secondary', size: 'sm',
                        onClick: () => setShowToken(v => !v),
                        children: [jsx(Glyph, { name: showToken ? 'eye-closed' : 'eye', size: '0.875rem' }), showToken ? 'Hide' : 'Show']
                      })
                    ]
                  })
                }),
                jsx(Separator, {}),
                jsxs('div', {
                  className: 'flex flex-col gap-1.5',
                  children: [
                    jsx('label', { htmlFor: 'hiveos-api-base', className: fieldLabelCls, children: 'API base URL' }),
                    jsx(Input, {
                      id: 'hiveos-api-base',
                      className: 'font-mono',
                      type: 'text', value: settings.api_base || '',
                      onChange: e => updateSettings({ api_base: e.target.value })
                    })
                  ]
                })
              ]
            }),
            jsxs('section', {
              className: panelCls,
              children: [
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx('span', {
                      className: 'flex size-7 items-center justify-center rounded-md bg-(--ui-bg-tertiary) text-(--ui-success)',
                      children: jsx(Glyph, { name: 'clock', size: '0.875rem' })
                    }),
                    jsx('span', { className: 'text-sm font-medium', children: 'Refresh & control' })
                  ]
                }),
                jsx(Separator, {}),
                jsx(ListRow, {
                  title: 'Dashboard refresh',
                  description: 'How often the fleet view polls Hive OS in the background.',
                  action: jsxs('div', {
                    className: 'flex items-center gap-2',
                    children: [
                      jsx(Input, {
                        id: 'hiveos-poll-seconds',
                        className: 'w-24',
                        type: 'number', min: 5, value: settings.poll_seconds,
                        onChange: e => updateSettings({ poll_seconds: e.target.value })
                      }),
                      jsx('span', { className: mutedCls, children: 'seconds' })
                    ]
                  })
                }),
                jsx(Separator, {}),
                jsx(ToggleRow, {
                  label: 'Allow control actions',
                  checked: !!settings.allow_control,
                  onChange: on => updateSettings({ allow_control: on }),
                  description: 'Lets the agent tools and the worker/flight-sheet buttons exec commands, restart the miner, change flight sheets and reboot rigs. Leave off for read-only monitoring.'
                }),
                jsx(Separator, {}),
                jsxs('div', {
                  className: 'flex flex-wrap items-center gap-2 pt-1',
                  children: [
                    jsxs(Button, {
                      type: 'button', variant: 'default',
                      disabled: busy || !settingsDirty, loading: busy,
                      onClick: saveSettings,
                      children: [jsx(Glyph, { name: 'check', size: '0.875rem' }), 'Save settings']
                    }),
                    jsxs(Button, {
                      type: 'button', variant: 'secondary',
                      disabled: busy || testing, loading: testing,
                      onClick: testConnection,
                      children: [jsx(Glyph, { name: 'zap', size: '0.875rem' }), 'Test connection']
                    }),
                    settings.api_token_set
                      ? jsxs(Button, {
                          type: 'button', variant: 'destructiveOutline',
                          disabled: busy, onClick: () => setClearOpen(true),
                          children: [jsx(Glyph, { name: 'trash', size: '0.875rem' }), 'Clear token']
                        })
                      : null
                  ]
                }),
                testResult
                  ? jsxs('div', {
                      className: cn('flex items-center gap-1.5 text-xs', testResult.startsWith('Failed') ? 'text-(--ui-danger)' : 'text-(--ui-success)'),
                      children: [
                        jsx(Glyph, { name: testResult.startsWith('Failed') ? 'error' : 'check', size: '0.875rem' }),
                        testResult
                      ]
                    })
                  : null
              ]
            })
          ]
        })
      : jsx('div', { className: panelCls, children: jsx(Skeleton, { className: 'h-24 w-full' }) })
  }

  return jsxs(Tabs, {
    value: tab,
    onValueChange: setTab,
    className: pageCls,
    children: [
      jsxs('div', {
        className: 'flex shrink-0 flex-col gap-3',
        children: [
          jsxs('div', {
            className: 'flex flex-wrap items-center gap-2.5',
            children: [
              jsxs('div', {
                className: 'flex min-w-0 items-center gap-2.5',
                children: [
                  jsx('span', {
                    className: 'flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--ui-bg-tertiary) text-(--ui-warning)',
                    children: jsx(Glyph, { name: 'flame', size: '1.25rem' })
                  }),
                  jsxs('div', {
                    className: 'flex min-w-0 flex-col',
                    children: [
                      jsx('span', { className: 'text-base font-semibold leading-tight', children: 'Hive OS' }),
                      jsx('span', { className: 'text-xs text-(--ui-text-tertiary)', children: 'Mining fleet' })
                    ]
                  })
                ]
              }),
              jsx(Badge, {
                variant: connState.badge,
                className: 'gap-1.5',
                children: [jsx(StatusDot, { tone: connState.dot }), connState.label]
              }),
              jsx('span', { className: 'flex-1' }),
              updatedAt
                ? jsxs('span', {
                    className: 'inline-flex items-center gap-1.5 text-xs text-(--ui-text-tertiary)',
                    title: updatedAt.toLocaleString(),
                    children: [jsx(Glyph, { name: 'clock', size: '0.875rem' }), `Updated ${fmtAgo(updatedAt, nowTick)}`]
                  })
                : null,
              jsxs(Button, {
                type: 'button', variant: 'secondary', size: 'sm',
                disabled: busy || refreshing, loading: refreshing,
                onClick: async () => {
                  setRefreshing(true)
                  try { await load(true) } finally { setRefreshing(false) }
                },
                children: [jsx(Glyph, { name: 'refresh', size: '0.875rem' }), 'Refresh']
              })
            ]
          }),
          jsx(TabsList, {
            className: 'h-auto w-fit max-w-full flex-wrap justify-start gap-0.5',
            children: tabs.map(t =>
              jsxs(TabsTrigger, {
                key: t.id, value: t.id, className: 'gap-1.5 text-xs',
                children: [
                  jsx(Glyph, { name: t.icon, size: '0.875rem' }),
                  t.label,
                  t.count != null ? jsx(Badge, { variant: 'muted', size: 'xs', children: String(t.count) }) : null
                ]
              })
            )
          }),
          jsx(Separator, {})
        ]
      }),
      errorBanner,
      jsx('div', { className: 'min-h-0 flex-1 overflow-y-auto px-1 pb-4', children: body }),
      jsx(ConfirmDialog, {
        open: clearOpen && tab === 'settings',
        onClose: () => setClearOpen(false),
        title: 'Clear the saved Hive OS API token?',
        description: 'The fleet view stops updating until you paste a new token. Your farms and workers in Hive OS are not changed.',
        confirmLabel: 'Clear token',
        busyLabel: 'Clearing…',
        doneLabel: 'Cleared',
        destructive: true,
        onConfirm: clearTokenNow
      })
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
