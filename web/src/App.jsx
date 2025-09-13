import React, { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import { create } from 'zustand'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001'

const STAKE_BUCKETS = [
  { label: '0–5$', min: 0, max: 5 },
  { label: '5–15$', min: 5, max: 15 },
  { label: '15–35$', min: 15, max: 35 },
  { label: '35–100$', min: 35, max: 100 },
  { label: '100$+', min: 100, max: null },
]

const STREETS = [
  { label: 'Preflop', value: 'PREFLOP' },
  { label: 'Flop', value: 'FLOP' },
  { label: 'Turn', value: 'TURN' },
  { label: 'River', value: 'RIVER' },
]

const useLiveStore = create((set) => ({
  lastUpdate: null,
  setUpdated: () => set({ lastUpdate: Date.now() })
}))

async function fetchJSON(path) {
  // IPC-aware fetch: when running under Electron, route to IPC channels; otherwise HTTP fetch
  const isElectron = typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.invoke === 'function'
  if (!isElectron) {
    const res = await fetch(`${API_URL}${path}`)
    if (!res.ok) throw new Error('API error')
    return res.json()
  }
  try {
    // Map REST-like paths to IPC calls
    if (path.startsWith('/api/tournaments/files')) {
      return await window.electronAPI.invoke('ph:getTournamentFiles')
    }
    if (path.startsWith('/api/stats/players')) {
      const url = new URL(path, 'http://ipc.local')
      const q = Object.fromEntries(url.searchParams.entries())
      return await window.electronAPI.invoke('ph:getPlayerStats', {
        tournamentId: q.tournament_id ? Number(q.tournament_id) : null,
        tournamentNumber: q.tournament_number ? Number(q.tournament_number) : null,
        currentTableOnly: q.current_table_only === '1' || q.current_table_only === 'true',
        baseTournamentId: q.base_tournament_id ? Number(q.base_tournament_id) : null,
        buyinMin: q.buyin_min != null ? Number(q.buyin_min) : null,
        buyinMax: q.buyin_max != null ? Number(q.buyin_max) : null,
        street: (q.street || 'PREFLOP').toString().toUpperCase(),
      })
    }
    if (path.startsWith('/api/stats/player/threebet-positions')) {
      const url = new URL(path, 'http://ipc.local')
      const q = Object.fromEntries(url.searchParams.entries())
      return await window.electronAPI.invoke('ph:getThreebetPositions', {
        tournamentId: Number(q.tournament_id),
        playerId: Number(q.player_id),
      })
    }
    if (path.startsWith('/api/stats/player/chips-series')) {
      const url = new URL(path, 'http://ipc.local')
      const q = Object.fromEntries(url.searchParams.entries())
      return await window.electronAPI.invoke('ph:getChipsSeries', {
        tournamentId: Number(q.tournament_id),
        playerId: Number(q.player_id),
      })
    }
    if (path.startsWith('/api/table/current')) {
      const url = new URL(path, 'http://ipc.local')
      const q = Object.fromEntries(url.searchParams.entries())
      return await window.electronAPI.invoke('ph:getCurrentTable', {
        tournamentId: Number(q.tournament_id),
      })
    }
    throw new Error('Unknown IPC path: ' + path)
  } catch (e) {
    console.error('IPC fetch failed', path, e)
    throw e
  }
}

function useTournamentFiles() {
  return useQuery({
    queryKey: ['tournamentFiles'],
    queryFn: () => fetchJSON('/api/tournaments/files'),
    staleTime: 5_000,
  })
}

function useStats(tab, tournamentId, bucket, street) {
  const key = { tab, tournamentId, bucket, street };
  return useQuery({
    queryKey: ['playerStats', key],
    queryFn: () => {
      if (!tournamentId) throw new Error('no tournament selected');
      if (tab === 'tournament') {
        return fetchJSON(`/api/stats/players?tournament_id=${tournamentId}&current_table_only=1&street=${street}`);
      } else if (tab === 'stakes') {
        const params = new URLSearchParams();
        params.set('base_tournament_id', String(tournamentId));
        if (bucket?.min != null) params.set('buyin_min', String(bucket.min));
        if (bucket?.max != null) params.set('buyin_max', String(bucket.max));
        params.set('street', String(street));
        return fetchJSON(`/api/stats/players?${params.toString()}`);
      } else { // global
        return fetchJSON(`/api/stats/players?base_tournament_id=${tournamentId}&street=${street}`);
      }
    },
    enabled: tournamentId != null && !!tab && !!street,
    staleTime: 5_000,
  })
}

function useThreebetPositions(tournamentId, playerId) {
  return useQuery({
    queryKey: ['threebetPositions', { tournamentId, playerId }],
    queryFn: () => fetchJSON(`/api/stats/player/threebet-positions?tournament_id=${tournamentId}&player_id=${playerId}`),
    enabled: !!tournamentId && !!playerId,
    staleTime: 5_000,
  })
}


function useChipsSeries(tournamentId, playerId) {
  return useQuery({
    queryKey: ['chipsSeries', { tournamentId, playerId }],
    queryFn: () => fetchJSON(`/api/stats/player/chips-series?tournament_id=${tournamentId}&player_id=${playerId}`),
    enabled: !!tournamentId && !!playerId,
    staleTime: 5_000,
  })
}

function useCurrentTable(tournamentId) {
  return useQuery({
    queryKey: ['currentTable', { tournamentId }],
    queryFn: () => fetchJSON(`/api/table/current?tournament_id=${tournamentId}`),
    enabled: !!tournamentId,
    staleTime: 2_000,
  })
}

function StatsTable({ data, onThreebetClick, onNameClick, street }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="text-left border-b">
            <th className="p-2" title="Nazwa gracza">Player</th>
            <th className="p-2" title="Wszystkie rozdania (również te z foldem)">Hands</th>
            <th className="p-2" title="VPIP: Voluntarily Put Money In Pot">VPIP %</th>
            <th className="p-2" title="PFR: Preflop Raise">PFR %</th>
            <th className="p-2" title="Aggresja ogólna = (Bet+Raise) / Wszystkie ręce (dla wybranej ulicy). Spada gdy częściej foldujesz/nie grasz.">Agg ogólna %</th>
            <th className="p-2" title="3-bet %: Re-raise rate na wybranej ulicy">3-bet %</th>
            <th className="p-2" title="Fold to 3-bet %: Pas po 3-becie na wybranej ulicy">Fold to 3-bet %</th>
          </tr>
        </thead>
        <tbody>
          {data.map((r) => (
            <tr key={r.player_id} className="border-b hover:bg-gray-50">
              <td className="p-2 font-medium">
                <button
                  className="underline text-blue-600 hover:text-blue-800"
                  onClick={() => onNameClick?.(r)}
                  title="Pokaż szczegóły statystyk"
                >
                  {r.name}
                </button>
              </td>
              <td className="p-2">{r.hands}</td>
              <td className="p-2">{r.vpip_pct}%</td>
              <td className="p-2">{r.pfr_pct}%</td>
              <td className="p-2">{r.agg_all_pct}%</td>
              <td className="p-2">
                <button
                  className="underline text-blue-600 hover:text-blue-800"
                  onClick={() => onThreebetClick?.(r)}
                  title="Show 3-bet% by position"
                >
                  {r.threebet_pct}%
                </button>
              </td>
              <td className="p-2">{r.fold_to_3bet_pct}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ThreebetModal({ tournamentId, player, onClose }) {
  const { data, isLoading, error } = useThreebetPositions(tournamentId, player?.player_id)
  if (!player) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white rounded shadow-lg w-96 max-w-[95vw] p-4">
        <div className="flex items-start justify-between mb-3">
          <h3 className="text-lg font-semibold">{player.name} — 3-bet% by position</h3>
          <button className="ml-2 text-gray-500 hover:text-gray-800" onClick={onClose}>✕</button>
        </div>
        {isLoading && <div>Loading...</div>}
        {error && <div className="text-red-600">Failed to load breakdown</div>}
        {data && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left border-b">
                <th className="py-1">Position</th>
                <th className="py-1">Hands</th>
                <th className="py-1">3-bets</th>
                <th className="py-1">3-bet %</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.position} className="border-b last:border-0">
                  <td className="py-1">{row.position}</td>
                  <td className="py-1">{row.hands}</td>
                  <td className="py-1">{row.threebets}</td>
                  <td className="py-1">{row.pct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}



function ChipsChart({ series, onPointClick }) {
  if (!Array.isArray(series) || series.length === 0) {
    return <div className="text-sm text-gray-500">Brak danych do wykresu stacka.</div>
  }
  const data = series.map((d, idx) => ({
    ...d,
    idx,
    xLabel: new Date(d.started_at).toLocaleTimeString(),
  }))
  return (
    <div className="w-full h-56">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 10, right: 20, bottom: 10, left: 0 }}>
          <XAxis dataKey="xLabel" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
          <YAxis tick={{ fontSize: 10 }} width={40} />
          <Tooltip formatter={(value, name, props) => {
            if (name === 'stack_start') return [value, 'Stack start']
            return [value, name]
          }} labelFormatter={(label, payload) => {
            const p = payload && payload[0] ? payload[0].payload : null
            return p ? new Date(p.started_at).toLocaleString() : label
          }} />
          <Line type="monotone" dataKey="stack_start" stroke="#2563eb" dot={{ r: 3, onClick: (p) => onPointClick?.(p.payload) }} activeDot={{ r: 5 }} />
        </LineChart>
      </ResponsiveContainer>
      <div className="text-[11px] text-gray-500 mt-1">Kliknij punkt, aby zobaczyć karty z tego rozdania (jeśli znane).</div>
    </div>
  )
}


function PlayerStatsModal({ player, tournamentId, street, onClose }) {
  if (!player) return null
  const lines = [
    { k: 'Hands', v: player.hands },
    { k: 'VPIP %', v: `${player.vpip_pct}%` },
    { k: 'PFR %', v: `${player.pfr_pct}%` },
    { k: 'Agg ogólna %', v: `${player.agg_all_pct}%` },
    { k: '3-bet %', v: `${player.threebet_pct}%` },
    { k: 'Fold to 3-bet %', v: `${player.fold_to_3bet_pct}%` },
  ]
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white rounded shadow-lg w-96 max-w-[95vw] p-4">
        <div className="flex items-start justify-between mb-3">
          <h3 className="text-lg font-semibold">{player.name} — Statystyki</h3>
          <button className="ml-2 text-gray-500 hover:text-gray-800" onClick={onClose}>✕</button>
        </div>
        <div className="text-xs text-gray-500 mb-2">Ulica dla 3-bet% i Fold to 3-bet%: {street}</div>
        <div className="text-sm whitespace-pre-line">
          {lines.map((row) => (
            <div key={row.k} className="px-2 py-1 rounded hover:bg-blue-100 transition-colors"><span className="font-medium">{row.k}:</span> {row.v}</div>
          ))}
        </div>
      </div>
    </div>
  )
}

function TableView({ tournamentId, onNameClick, statsById, street }) {
  const { data, isLoading } = useCurrentTable(tournamentId)
  const [activeId, setActiveId] = useState(null)

  // Per-tournament storage key for remembering the active player selection
  const storageKey = useMemo(() => `ph.activePlayer.${tournamentId ?? ''}`, [tournamentId])

  // Compute community board cards from latest hand (must be before any early return to keep Hooks order stable)
  const boardCards = useMemo(() => {
    const cards = []
    const flop = data?.board?.flop ? String(data.board.flop).trim() : ''
    if (flop) {
      const parts = flop.split(/\s+/).filter(Boolean)
      for (const c of parts) cards.push(c)
    }
    const t = data?.board?.turn ? String(data.board.turn).trim() : ''
    if (t) cards.push(t)
    const r = data?.board?.river ? String(data.board.river).trim() : ''
    if (r) cards.push(r)
    return cards
  }, [data?.board?.flop, data?.board?.turn, data?.board?.river])

  // When table data loads/changes, try to restore remembered player; otherwise pick first
  useEffect(() => {
    if (!data?.players?.length) return
    const ids = data.players.map(p => p.player_id)
    let stored = null
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) stored = Number(raw)
    } catch {}
    if (stored && ids.includes(stored)) {
      if (activeId !== stored) setActiveId(stored)
      return
    }
    if (!activeId || !ids.includes(activeId)) {
      setActiveId(ids[0])
    }
  }, [data, storageKey])

  // Persist selection whenever it changes
  useEffect(() => {
    if (activeId) {
      try { localStorage.setItem(storageKey, String(activeId)) } catch {}
    }
  }, [activeId, storageKey])

  if (!data || !data.players?.length) return null

  const playersSorted = [...data.players].sort((a,b) => a.seat_no - b.seat_no)
  const idx = playersSorted.findIndex(p => p.player_id === activeId)
  const rotated = idx > -1 ? [...playersSorted.slice(idx), ...playersSorted.slice(0, idx)] : playersSorted
  const N = rotated.length

  // Fixed ellipse dimensions (flattened vertically), centered container
  const WIDTH = 460
  const HEIGHT = 300
  const cx = WIDTH / 2
  const cy = HEIGHT / 2
  const rx = (WIDTH / 2) - 24 // padding for border
  const ry = (HEIGHT / 2) - 24 // smaller than rx for a flattened oval

  function pos(i) {
    const angle = Math.PI / 2 + (2 * Math.PI * i) / N // i=0 at bottom center
    const x = cx + rx * Math.cos(angle)
    const y = cy + ry * Math.sin(angle)
    return { left: `${x}px`, top: `${y}px` }
  }

  const suit = (c) => {
    const r = c?.[0]; const s = c?.[1]
    const sym = s === 'h' ? '♥' : s === 'd' ? '♦' : s === 'c' ? '♣' : s === 's' ? '♠' : ''
    const color = (s === 'h' || s === 'd') ? 'text-red-600' : 'text-gray-800'
    return <span className={color}>{r}{sym}</span>
  }

  return (
    <div className="mb-6">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-sm text-gray-600">Stół (aktualny):</span>
        <select
          className="border rounded px-2 py-1 text-sm"
          value={activeId ?? ''}
          onChange={e => setActiveId(Number(e.target.value) || null)}
          title="Wybierz aktywnego gracza (będzie na dole stołu)"
        >
          {playersSorted.map(p => (
            <option key={p.player_id} value={p.player_id}>{p.name}</option>
          ))}
        </select>
        <span className="text-xs text-gray-500">BTN/SB/BB oznaczone przy nazwach</span>
      </div>
      <div className="relative mx-auto rounded-full bg-green-50 border border-green-200" style={{ width: WIDTH, height: HEIGHT }}>
        {/* table border */}
        <div className="absolute rounded-full border border-green-300" style={{ inset: 8 }} />
        {/* Center board cards */}
        {boardCards.length > 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="bg-white/80 backdrop-blur-sm rounded px-2 py-1 shadow text-sm flex items-center gap-2">
              {boardCards.map((c, idx) => (
                <span key={idx} className="inline-block">
                  {suit(c)}
                </span>
              ))}
            </div>
          </div>
        )}
        {rotated.map((p, i) => (
          <div key={p.player_id} className="absolute -translate-x-1/2 -translate-y-1/2" style={pos(i)}>
            <div className="flex flex-col items-center">
              <div className={`px-2 py-1 rounded shadow bg-white text-xs whitespace-nowrap ${i===0 ? 'ring-2 ring-blue-400' : ''}`} title={`Seat ${p.seat_no}`}>
                <button
                  className="font-medium underline text-blue-600 hover:text-blue-800"
                  onClick={() => onNameClick?.(statsById?.[p.player_id])}
                  title="Pokaż szczegóły statystyk"
                >
                  {p.name}
                </button>
                <span className="ml-1 space-x-1">
                  {p.is_button ? <span className="inline-block px-1 rounded bg-yellow-100 text-yellow-700">BTN</span> : null}
                  {p.is_sb ? <span className="inline-block px-1 rounded bg-blue-100 text-blue-700">SB</span> : null}
                  {p.is_bb ? <span className="inline-block px-1 rounded bg-red-100 text-red-700">BB</span> : null}
                </span>
              </div>
              {/* Stats block: centered under the name block */}
              {statsById?.[p.player_id] && (
                <div className="mt-1">
                  <div className={`text-[11px] text-gray-700 rounded px-1.5 py-0.5 shadow-sm inline-flex items-center whitespace-nowrap ${((statsById[p.player_id]?.hands ?? 0) > 10) ? 'bg-green-100 border border-green-300' : 'bg-gray-50'}`}>
                    <span
                      className="inline-block mr-1"
                      title="VPIP: Voluntarily Put Money In Pot (udział w puli preflop)"
                    >
                      {Math.round(statsById[p.player_id].vpip_pct)}%
                    </span>
                    <span className="text-gray-400">\</span>
                    <span
                      className="inline-block mx-1"
                      title="PFR: Preflop Raise (podbicie preflop)"
                    >
                      {Math.round(statsById[p.player_id].pfr_pct)}%
                    </span>
                    <span className="text-gray-400">\</span>
                    <span
                      className="inline-block mx-1"
                      title="3-bet %: Re-raise rate (na wybranej ulicy)"
                    >
                      {Math.round(statsById[p.player_id].threebet_pct)}%
                    </span>
                    <span className="text-gray-400">\</span>
                    <span
                      className="inline-block ml-1"
                      title="OA: Aggresja ogólna — (Bet+Raise)/Wszystkie ręce dla wybranej ulicy"
                    >
                      {Math.round(statsById[p.player_id].agg_all_pct)}%
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function PlayerStatsPanel({ player, tournamentId, street }) {
  if (!player) {
    return (
      <div className="border rounded p-4 h-full">
        <div className="text-sm text-gray-600">Kliknij na nazwie gracza na grafice stołu, aby wyświetlić jego statystyki.</div>
      </div>
    )
  }

  const lines = [
    { k: 'Hands', v: player.hands },
    { k: 'VPIP %', v: `${player.vpip_pct}%` },
    { k: 'PFR %', v: `${player.pfr_pct}%` },
    { k: 'Agg ogólna %', v: `${player.agg_all_pct}%` },
    { k: '3-bet %', v: `${player.threebet_pct}%` },
    { k: 'Fold to 3-bet %', v: `${player.fold_to_3bet_pct}%` },
  ]
  return (
    <div className="border rounded p-4 h-full">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-base font-semibold">{player.name} — Statystyki</h3>
      </div>
      <div className="text-xs text-gray-500 mb-2">Ulica dla 3-bet% i Fold to 3-bet%: {street}</div>
      <div className="text-sm whitespace-pre-line">
        {lines.map((row) => (
          <div key={row.k} className="px-2 py-1 rounded hover:bg-blue-100 transition-colors"><span className="font-medium">{row.k}:</span> {row.v}</div>
        ))}
      </div>
    </div>
  )
}

export default function App() {
  const queryClient = useQueryClient()
  const { data: tfiles, isLoading: tfLoading, error: tfError } = useTournamentFiles()
  const [selectedTid, setSelectedTid] = useState(null)
  const [tbModalPlayer, setTbModalPlayer] = useState(null)
  const [hmModalPlayer, setHmModalPlayer] = useState(null)
  const [psModalPlayer, setPsModalPlayer] = useState(null)
  const [sidePlayer, setSidePlayer] = useState(null)
  const [tab, setTab] = useState('tournament')
  const [bucketIdx, setBucketIdx] = useState(0)
  const [street, setStreet] = useState('PREFLOP')

  // When tournament files load, default to newest entry that has tournament_id
  useEffect(() => {
    if (tfiles && tfiles.length) {
      const firstWithId = tfiles.find(t => t.tournament_id != null)
      if (firstWithId) setSelectedTid(firstWithId.tournament_id)
    }
  }, [tfiles])

  const bucket = tab === 'stakes' ? STAKE_BUCKETS[bucketIdx] : null
  const { data, isLoading, error } = useStats(tab, selectedTid, bucket, street)
  const statsById = useMemo(() => {
    const m = {}
    if (Array.isArray(data)) {
      for (const r of data) m[r.player_id] = r
    }
    return m
  }, [data])

  const { data: chipsSeries } = useChipsSeries(selectedTid, sidePlayer?.player_id)
  const [chipPoint, setChipPoint] = useState(null)

  // Keep the right-side panel in sync with current street and fresh stats
  useEffect(() => {
    if (sidePlayer && statsById[sidePlayer.player_id]) {
      setSidePlayer(statsById[sidePlayer.player_id])
    }
  }, [street, statsById, sidePlayer?.player_id])

  const setUpdated = useLiveStore(s => s.setUpdated)

  useEffect(() => {
    const isElectron = typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.on === 'function'
    if (isElectron) {
      const off = window.electronAPI.on('hand:new', () => {
        setUpdated()
        queryClient.invalidateQueries({ queryKey: ['tournamentFiles'] })
        queryClient.invalidateQueries({ queryKey: ['playerStats'] })
        queryClient.invalidateQueries({ queryKey: ['playerStats', { tournamentId: selectedTid }] })
        queryClient.invalidateQueries({ queryKey: ['currentTable'] })
        // Removed SHOWDOWN-related refresh
        // Force refresh of chips series chart if visible
        queryClient.refetchQueries({ queryKey: ['chipsSeries'], type: 'active' })
      })
      return () => { try { off && off() } catch {} }
    }
    const socket = io(API_URL, { transports: ['websocket'] })
    socket.on('connect', () => console.log('socket connected'))
    socket.on('hand:new', () => {
      setUpdated()
      queryClient.invalidateQueries({ queryKey: ['tournamentFiles'] })
      queryClient.invalidateQueries({ queryKey: ['playerStats'] })
      queryClient.invalidateQueries({ queryKey: ['playerStats', { tournamentId: selectedTid }] })
      queryClient.invalidateQueries({ queryKey: ['currentTable'] })
      // Force immediate refresh of SHOWDOWN data for active observers
      queryClient.refetchQueries({ queryKey: ['recentShowdowns'], type: 'active' })
      // Force refresh of chips series chart if visible
      queryClient.refetchQueries({ queryKey: ['chipsSeries'], type: 'active' })
    })
    return () => socket.disconnect()
  }, [queryClient, setUpdated, selectedTid])

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">Poker Stats</h1>

      <div className="mb-4 flex items-center gap-2">
        <label className="text-sm text-gray-600">Tournament:</label>
        <select
          className="border rounded px-2 py-1"
          disabled={tfLoading || tfError}
          value={selectedTid ?? ''}
          onChange={e => setSelectedTid(Number(e.target.value) || null)}
        >
          <option value="">-- select --</option>
          {tfiles?.map(t => (
            <option key={t.filename}
              value={t.tournament_id ?? ''}
              disabled={t.tournament_id == null}
            >
              {t.tournament_number ?? 'Unknown'} — {t.filename}
            </option>
          ))}
        </select>
        {tfError && <span className="text-red-600 text-sm">Failed to load tournaments</span>}
      </div>

      {/* Tabs */}
      <div className="mb-3">
        <div className="inline-flex rounded-md shadow-sm overflow-hidden border">
          {[
            { key: 'tournament', label: 'Turniej' },
            { key: 'stakes', label: 'Stawki' },
            { key: 'global', label: 'Globalne' },
          ].map((t) => (
            <button
              key={t.key}
              className={`px-3 py-1 text-sm ${tab === t.key ? 'bg-blue-600 text-white' : 'bg-white hover:bg-gray-50'} ${t.key !== 'global' ? 'border-r' : ''}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Stake buckets when in Stawki tab */}
      {tab === 'stakes' && (
        <div className="mb-4 flex flex-wrap gap-2">
          {STAKE_BUCKETS.map((b, idx) => (
            <button
              key={b.label}
              className={`px-2 py-1 rounded border text-sm ${bucketIdx === idx ? 'bg-blue-100 border-blue-400' : 'bg-white hover:bg-gray-50'}`}
              onClick={() => setBucketIdx(idx)}
              title={`Agreguj turnieje z wpisowym ${b.label}`}
            >
              {b.label}
            </button>
          ))}
        </div>
      )}

      {isLoading && <div>Loading...</div>}
      {error && <div className="text-red-600">Error loading stats</div>}
      {data && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start mb-4">
            <div>
              <TableView tournamentId={selectedTid} onNameClick={(player) => setSidePlayer(player)} statsById={statsById} street={street} />
            </div>
            <PlayerStatsPanel player={sidePlayer} tournamentId={selectedTid} street={street} />
          </div>
          {/* Chips chart under table graphic */}
          <div className="mb-4">
            {sidePlayer ? (
              <>
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm text-gray-700">Wykres stacka gracza:</span>
                  <span className="text-sm font-medium">{sidePlayer.name}</span>
                </div>
                <ChipsChart series={chipsSeries || []} onPointClick={(p) => setChipPoint(p)} />
                {chipPoint && (
                  <div className="mt-2 text-sm text-gray-700">
                    <div>Wybrane rozdanie: {new Date(chipPoint.started_at).toLocaleString()}</div>
                    <div>Karty: {chipPoint.card1 && chipPoint.card2 ? (<span>{chipPoint.card1} {chipPoint.card2}</span>) : (<span>Brak danych o kartach</span>)}</div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-sm text-gray-500">Wybierz gracza na grafice stołu, aby zobaczyć wykres stacka.</div>
            )}
          </div>
          <div className="mb-2 text-xs text-gray-500">
            Hands = wszystkie rozdania (również te z foldem). 3-bet% i Fold to 3-bet% zależą od wybranej ulicy poniżej.
          </div>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-600">Ulica dla 3-bet% i Fold to 3-bet%:</span>
            {STREETS.map((s) => (
              <button
                key={s.value}
                className={`px-2 py-1 rounded border text-sm ${street === s.value ? 'bg-blue-100 border-blue-400' : 'bg-white hover:bg-gray-50'}`}
                onClick={() => setStreet(s.value)}
                title={`Pokaż 3-bet% i Fold to 3-bet% dla ulicy ${s.label}`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <StatsTable data={data} onThreebetClick={(player) => setTbModalPlayer(player)} onHeatmapClick={(player) => setHmModalPlayer(player)} onNameClick={(player) => setPsModalPlayer(player)} street={street} />
          {tbModalPlayer && (
            <ThreebetModal
              tournamentId={selectedTid}
              player={tbModalPlayer}
              onClose={() => setTbModalPlayer(null)}
            />
          )}
          {hmModalPlayer && (
            <HeatmapModal
              tournamentId={selectedTid}
              player={hmModalPlayer}
              onClose={() => setHmModalPlayer(null)}
            />
          )}
          {psModalPlayer && (
            <PlayerStatsModal
              player={psModalPlayer}
              tournamentId={selectedTid}
              street={street}
              onClose={() => setPsModalPlayer(null)}
            />
          )}
        </>
      )}
    </div>
  )}
