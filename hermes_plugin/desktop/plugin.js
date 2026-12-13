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

import { cn, host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'hermes-hiveos'
let CTX = null

function rest(path, opts) {
  return CTX.rest(`/api/plugins/hermes-hiveos${path}`, opts)
}

function post(path, body) {
  return rest(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  })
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
  const startAt = units.findIndex(x => given.startsWith(x))
  if (startAt > 0) u = startAt
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000
    u += 1
  }
  return `${v.toFixed(v >= 100 ? 0 : 2)} ${units[u]}H/s${h.algo ? ` · ${h.algo}` : ''}`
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

function StatCard({ label, value, sub }) {
  return jsxs('div', {
    className: statCardCls,
    children: [
      jsx('div', { className: sectionTitleCls, children: label }),
      jsx('div', { className: 'text-xl font-semibold leading-none', children: value }),
      sub ? jsx('div', { className: 'text-xs opacity-60', children: sub }) : null
    ]
  })
}

function WorkerRow({ worker, controls, onControl, busy }) {
  const w = worker
  return jsxs('div', {
    className: cardCls,
    children: [
      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          jsx('span', { className: 'text-sm font-semibold', children: w.name || `worker ${w.id}` }),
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
          w.power_draw != null ? jsx('span', { children: `${w.power_draw} W` }) : null,
          ...(w.hashrates || []).map((h, i) => jsx('span', { key: i, children: fmtHash(h) })),
          w.gpu_models && w.gpu_models.length
            ? jsx('span', { className: 'opacity-70', children: w.gpu_models.filter(Boolean).join(', ') })
            : null
        ]
      }),
      controls
        ? jsxs('div', {
            className: 'flex gap-2 pt-1',
            children: [
              jsx('button', {
                type: 'button', className: btnCls, disabled: busy,
                onClick: () => onControl('miner', w, 'restart'),
                children: 'Restart miner'
              }),
              jsx('button', {
                type: 'button', className: dangerBtnCls, disabled: busy,
                onClick: () => {
                  if (window.confirm(`Reboot ${w.name}?`)) onControl('reboot', w)
                },
                children: 'Reboot…'
              })
            ]
          })
        : null
    ]
  })
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function HivePage() {
  const [tab, setTab] = useState('overview')
  const [status, setStatus] = useState(null)
  const [farms, setFarms] = useState([])
  const [workersByFarm, setWorkersByFarm] = useState({})
  const [farmSel, setFarmSel] = useState(null)
  const [messages, setMessages] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)
  const [settings, setSettings] = useState(null)
  const [tokenInput, setTokenInput] = useState('')
  const [testResult, setTestResult] = useState('')
  const timer = useRef(null)

  const load = useCallback(async (fresh) => {
    try {
      const st = await rest('/status')
      setStatus(st)
      if (!st.configured) return
      const f = await rest(`/farms${fresh ? '?fresh=1' : ''}`)
      const farmList = f.farms || []
      setFarms(farmList)
      const byFarm = {}
      await Promise.all(
        farmList.map(async farm => {
          const w = await rest(`/farms/${farm.id}/workers${fresh ? '?fresh=1' : ''}`)
          byFarm[farm.id] = w.workers || []
        })
      )
      setWorkersByFarm(byFarm)
      setUpdatedAt(new Date())
      setError('')
    } catch (e) {
      setError(String((e && e.message) || e))
    }
  }, [])

  useEffect(() => {
    load(false)
  }, [load])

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
      rest('/settings').then(setSettings).catch(() => {})
    }
  }, [tab, settings])

  useEffect(() => {
    if (tab === 'messages') {
      const farmId = farmSel || (farms[0] && farms[0].id)
      if (farmId) {
        rest(`/farms/${farmId}/messages`)
          .then(d => setMessages(d.messages || []))
          .catch(e => setError(String((e && e.message) || e)))
      }
    }
  }, [tab, farmSel, farms])

  const allWorkers = farms.flatMap(f => (workersByFarm[f.id] || []).map(w => ({ ...w, farmName: f.name })))
  const onlineWorkers = allWorkers.filter(w => w.online)
  const gpusOnline = onlineWorkers.reduce((n, w) => n + (w.gpus_online || 0), 0)
  const gpusOffline = onlineWorkers.reduce((n, w) => n + (w.gpus_offline || 0), 0)
  const totalPower = onlineWorkers.reduce((n, w) => n + (w.power_draw || 0), 0)
  const problemWorkers = onlineWorkers.filter(w => (w.problems || []).length)

  const act = async fn => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      host.notify({ kind: 'error', message: String((e && e.message) || e) })
    } finally {
      setBusy(false)
    }
  }

  const onControl = (kind, worker, action) =>
    act(async () => {
      if (kind === 'miner') await post(`/farms/${worker.farm_id}/workers/${worker.id}/miner`, { action })
      if (kind === 'reboot') await post(`/farms/${worker.farm_id}/workers/${worker.id}/reboot`, {})
      host.notify({ kind: 'info', message: `${kind === 'miner' ? `Miner ${action}` : 'Reboot'} sent to ${worker.name}` })
      setTimeout(() => load(true), 3000)
    })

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
      setTokenInput('')
      host.notify({ kind: 'info', message: 'Hive OS settings saved' })
      load(true)
    })

  const clearToken = () =>
    act(async () => {
      const saved = await post('/settings', { api_token: '__clear__' })
      setSettings(saved)
      setStatus(null)
      host.notify({ kind: 'info', message: 'Hive OS API token cleared' })
    })

  const testConnection = () =>
    act(async () => {
      setTestResult('Testing…')
      try {
        const r = await post('/test', {})
        setTestResult(`Connected — ${r.farms} farm(s) visible`)
      } catch (e) {
        setTestResult(`Failed: ${String((e && e.message) || e)}`)
      }
    })

  const header = jsxs('div', {
    className: 'flex flex-wrap items-center gap-2',
    children: [
      jsx('div', { className: 'mr-2 text-lg font-semibold', children: 'Hive OS' }),
      ['overview', 'workers', 'messages', 'settings'].map(t =>
        jsx('button', {
          key: t, type: 'button', className: tabCls(tab === t),
          onClick: () => setTab(t),
          children: t[0].toUpperCase() + t.slice(1)
        })
      ),
      jsx('span', { className: 'flex-1' }),
      updatedAt
        ? jsx('span', { className: 'text-xs opacity-50', children: `Updated ${updatedAt.toLocaleTimeString()}` })
        : null,
      jsx('button', {
        type: 'button', className: btnCls, disabled: busy,
        onClick: () => act(() => load(true)),
        children: 'Refresh'
      })
    ]
  })

  let body
  if (status && !status.configured && tab !== 'settings') {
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
              value: `${onlineWorkers.length}/${allWorkers.length}`
            }),
            jsx(StatCard, {
              label: 'GPUs online',
              value: String(gpusOnline),
              sub: gpusOffline ? `${gpusOffline} offline` : undefined
            }),
            jsx(StatCard, { label: 'Power draw', value: `${totalPower} W` }),
            jsx(StatCard, {
              label: 'Rigs with problems',
              value: String(problemWorkers.length),
              sub: problemWorkers.length
                ? problemWorkers.map(w => w.name).join(', ')
                : 'all clear'
            })
          ]
        }),
        ...farms.map(farm =>
          jsxs('div', {
            key: farm.id, className: 'flex flex-col gap-2',
            children: [
              jsx('div', { className: sectionTitleCls, children: farm.name || `farm ${farm.id}` }),
              ...((workersByFarm[farm.id] || []).map(w =>
                jsx(WorkerRow, {
                  key: w.id, worker: w,
                  controls: !!(status && status.allow_control),
                  onControl, busy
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
      children: allWorkers.map(w =>
        jsx(WorkerRow, {
          key: `${w.farm_id}-${w.id}`, worker: w,
          controls: !!(status && status.allow_control),
          onControl, busy
        })
      )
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
              onClick: () => setFarmSel(f.id),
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
                      jsx('span', { className: 'text-xs opacity-50', children: fmtTime(m.time) })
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
          : [jsx('div', { key: 'none', className: 'text-sm opacity-60', children: 'No messages.' })])
      ]
    })
  } else if (tab === 'settings') {
    body = settings
      ? jsxs('div', {
          className: cardCls + ' max-w-xl',
          children: [
            jsx('div', { className: sectionTitleCls, children: 'Hive OS API access' }),
            jsx('label', { className: 'text-[13px] font-medium', children: 'API token' }),
            jsx('input', {
              className: inputCls, type: 'password', value: tokenInput,
              placeholder: settings.api_token_set
                ? `Token set (…${settings.api_token_tail}) — paste a new one to replace`
                : 'Paste your Hive OS API token',
              onChange: e => setTokenInput(e.target.value)
            }),
            jsx('label', { className: 'text-[13px] font-medium', children: 'API base URL' }),
            jsx('input', {
              className: inputCls, type: 'text', value: settings.api_base || '',
              onChange: e => setSettings({ ...settings, api_base: e.target.value })
            }),
            jsx('label', { className: 'text-[13px] font-medium', children: 'Dashboard refresh (seconds)' }),
            jsx('input', {
              className: inputCls, type: 'number', value: settings.poll_seconds,
              onChange: e => setSettings({ ...settings, poll_seconds: e.target.value })
            }),
            jsxs('label', {
              className: 'flex items-center gap-2 text-[13px]',
              children: [
                jsx('input', {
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
                jsx('button', { type: 'button', className: primaryBtnCls, disabled: busy, onClick: saveSettings, children: 'Save settings' }),
                jsx('button', { type: 'button', className: btnCls, disabled: busy, onClick: testConnection, children: 'Test connection' }),
                settings.api_token_set
                  ? jsx('button', { type: 'button', className: dangerBtnCls, disabled: busy, onClick: clearToken, children: 'Clear token' })
                  : null
              ]
            }),
            testResult ? jsx('div', { className: 'text-[13px] opacity-80', children: testResult }) : null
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
            className: 'rounded-xl bg-red-500/10 p-3 text-[13px] text-red-200',
            children: [error]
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
