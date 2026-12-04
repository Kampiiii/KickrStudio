// Coach als Mitfahrer in der 3D-Ansicht. Er fährt mit demselben Physikmodell wie du (world.ts), nur mit
// seiner eigenen Leistung:
//  • „Ziel-Watt“: genau die Zielleistung des aktuellen Abschnitts; zu Beginn jedes Abschnitts startet er neben dir.
//  • „Bestleistung“: die Leistung deiner besten früheren Fahrt desselben Programms, Sekunde für Sekunde
//    (beste = höchste Durchschnittsleistung unter den vollständigen Fahrten).
// Ohne Ziel (z. B. freies Fahren ohne Sollwert) fährt er Grundlage (65 % FTP).
import { bridge, type Session, type Settings } from '../bridge'
import { getState, type PlayerState } from '../state'
import { targetPctAt } from './model'

export type CoachRideMode = 'target' | 'best' | 'off'
const KEY = 'ks-coach-ride'

let mode: CoachRideMode = (() => {
  try { const v = localStorage.getItem(KEY); return v === 'best' || v === 'off' ? v : 'target' } catch { return 'target' }
})()
export const getCoachRideMode = () => mode
export function setCoachRideMode(m: CoachRideMode) { mode = m; try { localStorage.setItem(KEY, m) } catch { /* ohne Speicher */ } }
export const COACH_RIDE_LABEL: Record<CoachRideMode, string> = { target: 'Ziel-Watt', best: 'Bestleistung', off: 'aus' }

export interface CoachRideInfo {
  power: number        // Leistung des Coachs jetzt (W)
  cadence: number      // für die Animation
  label: string        // z. B. „Ziel 180 W“ oder „Bestleistung 03.12.“
  resyncKey: string    // ändert sich → Coach startet neben dir (neuer Abschnitt)
}

// ---------- Bestleistung (einmal je Programm und Fahrt laden) ----------
let best: { key: string; session: Session | null; loading: boolean } | null = null

async function pickBest(workoutId: string, totalSec: number): Promise<Session | null> {
  const list = await bridge.listSessions()
  // nur vollständige Fahrten zählen (keine kurzen Tests oder Abbrüche)
  const cand = list.filter(s => s.workoutId === workoutId && s.durationSec >= totalSec * 0.95)
  if (!cand.length) return null
  const top = cand.reduce((a, b) => (b.summary.avgPower > a.summary.avgPower ? b : a))
  return bridge.getSession(top.id)
}

function ensureBest(p: PlayerState) {
  const id = p.workout?.id
  if (!id) return
  const key = `${id}|${p.startedAt}`
  if (best?.key === key) return
  best = { key, session: null, loading: true }
  const total = p.steps.length ? p.steps[p.steps.length - 1].endSec : 0
  pickBest(id, total)
    .then(s => { if (best?.key === key) best = { key, session: s, loading: false } })
    .catch(() => { if (best?.key === key) best = { key, session: null, loading: false } })
}

export function coachRideInfo(p: PlayerState, settings: Settings): CoachRideInfo | null {
  if (mode === 'off' || (p.status !== 'riding' && p.status !== 'paused') || p.tour) return null
  const ftp = settings.ftp || 200
  const { step } = targetPctAt(p.steps, p.elapsed)
  const stepIdx = step ? p.steps.indexOf(step) : -1

  if (mode === 'best') {
    ensureBest(p)
    const s = best?.session
    if (!s) return { power: 0, cadence: 0, label: best?.loading ? 'lädt …' : 'noch keine Bestleistung', resyncKey: 'none' }
    const sample = s.samples[Math.min(s.samples.length - 1, Math.floor(p.elapsed))]
    const date = new Date(s.startedAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })
    const over = p.elapsed >= s.samples.length
    return { power: over ? 0 : sample?.power ?? 0, cadence: over ? 0 : sample?.cadence ?? 88, label: `Bestleistung ${date}`, resyncKey: 'best' }
  }

  const target = p.currentTarget || Math.round(ftp * 0.65)
  return { power: target, cadence: 88, label: p.currentTarget ? `Ziel ${p.currentTarget} W` : `Grundlage ${target} W`, resyncKey: `step-${stepIdx}` }
}

// HUD/Coach-Tipps: aktuelle Info ohne Zugriff auf die Welt
export const currentCoachRide = () => { const st = getState(); return st.settings ? coachRideInfo(st.player, st.settings) : null }
