// Coach: gibt während der Fahrt Hinweise aus den Live-Daten (Leistung, Ziel, Trittfrequenz, Puls,
// Abschnitte, Abstand zum Mitfahrer, Steigung bei Touren). Regelbasiert, läuft einmal pro Sekunde.
// Hinweise erscheinen als Sprechblase (state.coachMsg) und auf Wunsch zusätzlich als Sprache.
//
// Damit der Coach nicht nervt: zwischen zwei Hinweisen mindestens 12 s (Abschnittswechsel und
// Warnungen dürfen vordrängeln), jeder Hinweis hat außerdem eine eigene Sperrzeit.
import { bridge, type Checkin, type Settings } from '../bridge'
import { getState, setState, type CoachMsg, type PlayerState, type Telemetry } from '../state'
import { targetPctAt, type Step } from './model'
import { rideInfo } from './world'

export type CoachTalk = 'on' | 'voice' | 'off'
const TALK_KEY = 'ks-coach-talk'
let talk: CoachTalk = (() => {
  try { const v = localStorage.getItem(TALK_KEY); return v === 'voice' || v === 'off' ? v : 'on' } catch { return 'on' }
})()
export const getCoachTalk = () => talk
export function setCoachTalk(t: CoachTalk) {
  talk = t
  try { localStorage.setItem(TALK_KEY, t) } catch { /* ohne Speicher */ }
  if (t !== 'voice') try { speechSynthesis.cancel() } catch { /* ohne Sprachausgabe */ }
  if (t === 'off') setState({ coachMsg: null })
}
export const COACH_TALK_LABEL: Record<CoachTalk, string> = { on: 'Coach: Text', voice: 'Coach: Text + Stimme', off: 'Coach: aus' }

// ---------- Ausgabe ----------
const MIN_GAP_MS = 12_000
let lastSaidAt = 0
let msgId = 0
const lastByKey = new Map<string, number>()

function speak(text: string) {
  try {
    const synth = window.speechSynthesis
    if (!synth) return
    const u = new SpeechSynthesisUtterance(text.replace(/[–—]/g, ',').replace(/\s+/g, ' '))
    u.lang = 'de-DE'
    const voice = synth.getVoices().find(v => v.lang.startsWith('de'))
    if (voice) u.voice = voice
    u.rate = 1.05
    synth.cancel()
    synth.speak(u)
  } catch { /* ohne Sprachausgabe */ }
}

// prio: darf die Mindestpause unterschreiten (Abschnittswechsel, Warnungen) – aber nie unter 4 s
function say(key: string, text: string, tone: CoachMsg['tone'], cooldownSec = 90, prio = false): boolean {
  const now = Date.now()
  if (talk === 'off') return false
  if (now - (lastByKey.get(key) ?? -Infinity) < cooldownSec * 1000) return false
  if (now - lastSaidAt < (prio ? 4000 : MIN_GAP_MS)) return false
  lastByKey.set(key, now)
  lastSaidAt = now
  setState({ coachMsg: { id: ++msgId, text, tone, ts: now } })
  if (talk === 'voice') speak(text)
  return true
}

// Bedingung muss `secs` Sekunden am Stück gelten (Ticks à 1 s)
const counters = new Map<string, number>()
function held(key: string, cond: boolean, secs: number): boolean {
  const n = cond ? (counters.get(key) ?? 0) + 1 : 0
  counters.set(key, n)
  return n >= secs
}

// ---------- Zustand der aktuellen Fahrt ----------
const FORM_TIPS = [
  'Schultern locker lassen, den Lenker nur leicht greifen.',
  'Runder Tritt: unten durchziehen, oben nach vorn schieben.',
  'Oberkörper ruhig halten – die Kraft kommt aus den Beinen.',
  'Ruhig und tief atmen, nicht pressen.',
  'Denk ans Trinken – ein paar Schlucke.',
  'Knie bleiben über den Pedalen, nicht nach außen kippen.',
]

let ride = {
  key: '', status: '' as PlayerState['status'] | '', stepIdx: -2, stepPraised: false, km: 0,
  contextAsked: false, tipIdx: 0, finishedSaid: false,
}
function resetRide(key: string) {
  ride = { key, status: '', stepIdx: -2, stepPraised: false, km: 0, contextAsked: false, tipIdx: Math.floor(Math.random() * FORM_TIPS.length), finishedSaid: false }
  counters.clear()
  lastByKey.clear()
  lastSaidAt = 0
}

const ZONE_SHORT = (pct: number, s: Settings) => {
  const z = s.powerZones.find(z => pct <= z.pctHigh) ?? s.powerZones[s.powerZones.length - 1]
  return z?.name ?? ''
}
const watts = (pct: number, p: PlayerState, s: Settings) => Math.round((pct / 100) * (s.ftp || 200) * (1 + p.trimPct / 100))
const isHard = (st: Step | undefined) => !!st && !st.freeride && Math.max(st.startPct, st.endPct) >= 88
const isEasy = (st: Step | undefined) => !!st && !st.freeride && Math.max(st.startPct, st.endPct) < 76

function announceStep(step: Step, idx: number, p: PlayerState, s: Settings) {
  const len = step.endSec - step.startSec
  const dur = len >= 60 ? `${Math.round(len / 60)} min` : `${len} s`
  let text: string
  if (step.freeride) text = `Freies Fahren, ${dur} – fahr nach Gefühl.`
  else if (step.startPct !== step.endPct) {
    text = `${step.label}: ${dur} von ${watts(step.startPct, p, s)} auf ${watts(step.endPct, p, s)} Watt.`
  } else {
    const zone = ZONE_SHORT(step.startPct, s)
    text = `${step.label}: ${dur} mit ${watts(step.startPct, p, s)} Watt${zone ? ` – ${zone}` : ''}.`
    if (step.label.startsWith('Pause')) text += ' Locker kurbeln und erholen.'
    else if (isHard(step)) text += ' Trittfrequenz hoch halten!'
  }
  if (idx === 0) text = `Los geht’s – ich fahre mit. ${text}`
  say(`step-${idx}`, text, isHard(step) ? 'push' : step.label.startsWith('Pause') ? 'calm' : 'info', 9999, true)
}

// ---------- Tagesform zum Start ----------
const todayIso = () => new Date().toLocaleDateString('sv-SE')
function checkinToday(): Checkin {
  try { const v = JSON.parse(localStorage.getItem('kickr.checkin') || 'null'); return v?.day === todayIso() ? v.data : {} } catch { return {} }
}
function firstSentences(text: string, max = 150) {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '))
  return end > 40 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + ' …'
}
async function startContext(key: string) {
  const c = checkinToday()
  const complaints = [c.dizzy && 'Schwindel', c.ear_pressure && 'Ohrdruck', c.pain && 'Schmerzen'].filter(Boolean) as string[]
  if (complaints.length) {
    say('ctx-checkin', `Du hast heute ${complaints.join(' und ')} angegeben – bleib locker. Wenn es stärker wird, hör sofort auf.`, 'calm', 9999, true)
    return
  }
  if (c.tired) { say('ctx-checkin', 'Du bist heute müde – wir fahren das ruhig. Lieber etwas weniger als zu viel.', 'calm', 9999, true); return }
  try {
    const r = await bridge.cloudRecommendation()
    const rec = r.ok ? r.recommendation : null
    if (!rec || rec.day !== todayIso() || ride.key !== key) return
    if (rec.restDay) say('ctx-rec', 'Der Trainer hatte heute Ruhetag empfohlen – fahr bitte nur ganz locker.', 'calm', 9999, true)
    else if (rec.reasons) say('ctx-rec', `Heute laut Trainer: ${firstSentences(rec.reasons)}`, 'info', 9999, true)
  } catch { /* ohne Cloud kein Tageskontext */ }
}

// ---------- Regeln ----------
function tick() {
  const st = getState()
  const p = st.player
  const s = st.settings
  if (!s) return
  const key = p.startedAt ?? ''
  if (key && key !== ride.key) resetRide(key)
  if (!key) return
  const prev = ride.status
  ride.status = p.status

  if (p.status === 'finished') {
    if (!ride.finishedSaid) { ride.finishedSaid = true; say('finish', 'Geschafft! Gute Einheit – jetzt locker ausrollen und trinken.', 'praise', 9999, true) }
    return
  }
  if (p.status === 'paused') {
    if (prev === 'riding') say('pause', p.pausedByDisconnect ? 'Verbindung zum Trainer weg – ich warte.' : 'Pause – ich warte auf dich.', 'calm', 30, true)
    return
  }
  if (p.status !== 'riding') return
  if (prev === 'paused') say('resume', 'Weiter geht’s!', 'push', 30, true)

  if (p.elapsed <= 3 && p.tour) say('hello', 'Los geht’s – gute Tour!', 'info', 9999, true)
  if (!ride.contextAsked && p.elapsed >= 8) { ride.contextAsked = true; void startContext(key) }

  const tel = st.telemetry
  const stale = st.dataStale
  if (p.tour) tourRules(p, tel, s, stale)
  else workoutRules(p, tel, s, stale)
  if (!stale) hrRules(p, tel, s)
  if (!p.tour) worldRules(p)

  // Haltungs-/Atemtipp, wenn länger nichts gesagt wurde
  if (Date.now() - lastSaidAt > 75_000 && p.elapsed > 60) {
    if (say(`tip-${ride.tipIdx}`, FORM_TIPS[ride.tipIdx], 'info', 600)) ride.tipIdx = (ride.tipIdx + 1) % FORM_TIPS.length
    else ride.tipIdx = (ride.tipIdx + 1) % FORM_TIPS.length
  }
}

function workoutRules(p: PlayerState, tel: Telemetry, s: Settings, stale: boolean) {
  const { step } = targetPctAt(p.steps, p.elapsed)
  if (!step) return
  const idx = p.steps.indexOf(step)
  const next = p.steps[idx + 1]
  if (idx !== ride.stepIdx) {
    ride.stepIdx = idx
    ride.stepPraised = false
    for (const k of ['pLow', 'pHigh', 'cadLow', 'cadHigh']) counters.delete(k)
    announceStep(step, idx, p, s)
  }
  const len = step.endSec - step.startSec
  const inStep = p.elapsed - step.startSec
  const left = step.endSec - p.elapsed

  if (isHard(step) && len >= 90 && left <= 30 && left > 25) say(`last30-${idx}`, 'Noch 30 Sekunden – halt durch!', 'push', 9999, true)
  if (len >= 180 && inStep >= Math.floor(len / 2) && inStep < Math.floor(len / 2) + 5) say(`half-${idx}`, 'Halbzeit in diesem Abschnitt.', 'info', 9999)
  if (next && isHard(next) && !isHard(step) && left <= 10 && left > 5) {
    say(`prep-${idx}`, `Gleich wird’s härter: ${watts(Math.max(next.startPct, next.endPct), p, s)} Watt. Schon mal die Trittfrequenz anheben.`, 'push', 9999, true)
  }

  if (stale) return
  const power = tel.power ?? 0
  const cad = tel.cadence ?? 0
  const target = p.currentTarget
  // Leistung gegenüber Ziel (die ersten 15 s eines Abschnitts regelt der Trainer noch nach)
  if (!step.freeride && target > 0 && inStep > 15) {
    if (held('pLow', power > 0 && power < target * 0.9, 10)) {
      say('pLow', cad > 0 && cad < 75
        ? `Du liegst unter dem Ziel (${power} statt ${target} W) – schneller treten, dann zieht der Trainer mit.`
        : `Du liegst unter dem Ziel: ${power} statt ${target} Watt. Dranbleiben!`, 'push', 60)
    }
    if (held('pHigh', power > target * 1.1, 10)) say('pHigh', `Etwas über dem Ziel (${power} W) – ruhig bleiben, ${target} Watt reichen.`, 'calm', 90)
  }
  // Trittfrequenz
  if (held('cadLow', cad > 0 && cad < 70, 15)) say('cadLow', `Trittfrequenz ${cad} – lieber leichter und runder treten, 85 bis 95 ist ideal.`, 'info', 120)
  if (held('cadHigh', cad > 110, 15)) say('cadHigh', `Trittfrequenz ${cad} – das ist sehr hoch, etwas ruhiger treten.`, 'calm', 120)
}

function hrRules(p: PlayerState, tel: Telemetry, s: Settings) {
  const hr = tel.hr
  if (!hr || !s.hrMax) return
  const rel = hr / s.hrMax
  if (held('hrVeryHigh', rel > 0.92, 10)) {
    say('hrVeryHigh', `Puls ${hr} – das ist sehr hoch. Nimm Leistung raus. Bei Schwindel, Druck oder Schmerzen sofort Pause.`, 'calm', 120, true)
    return
  }
  if (p.tour) return
  const { step } = targetPctAt(p.steps, p.elapsed)
  if (!isEasy(step ?? undefined)) { counters.delete('hrEasyHigh'); counters.delete('hrGood'); return }
  if (held('hrEasyHigh', rel > 0.8, 20)) {
    say('hrEasyHigh', `Puls ${hr} ist für diesen lockeren Teil recht hoch – nimm mit „−“ ein paar Prozent raus.`, 'calm', 180)
  } else if (!ride.stepPraised && held('hrGood', rel >= 0.65 && rel <= 0.78, 60)) {
    if (say(`hrGood-${ride.stepIdx}`, `Puls ${hr} – genau richtig für Grundlage. So weiter.`, 'praise', 9999)) ride.stepPraised = true
  }
}

// Abstand zum Mitfahrer und Kilometer – nur wenn die 3D-Ansicht sichtbar ist
function worldRules(p: PlayerState) {
  const ri = rideInfo()
  if (!ri.worldVisible) return
  const km = Math.floor(ri.distM / 1000)
  if (km > ride.km) { ride.km = km; say(`km-${km}`, `${km} Kilometer geschafft.`, 'praise', 9999) }
  if (ri.coachGapM == null || p.elapsed < 20) return
  const gap = Math.round(ri.coachGapM)
  const best = ri.coachLabel.startsWith('Bestleistung')
  if (held('gapBehind', gap < -25, 10)) {
    say('gapBehind', best ? `Deine Bestleistung liegt ${-gap} m vorn – da geht noch was!` : `Ich bin ${-gap} m vor dir – komm ran!`, 'push', 75)
  } else if (held('gapAhead', gap > 25, 10)) {
    say('gapAhead', best ? `Du liegst ${gap} m vor deiner Bestleistung – stark!` : `Du bist ${gap} m vor mir – stark, aber nicht überziehen.`, 'praise', 120)
  }
}

function tourRules(p: PlayerState, tel: Telemetry, s: Settings, stale: boolean) {
  const t = p.tour!
  const km = Math.floor(t.distM / 1000)
  if (km > ride.km) { ride.km = km; if (km % 5 === 0) say(`km-${km}`, `${km} Kilometer geschafft.`, 'praise', 9999) }
  if (held('climb', t.gradeReal > 5, 5)) say('climb', `Anstieg mit ${Math.round(t.gradeReal)} % – kleiner Gang, sitzen bleiben, gleichmäßig treten.`, 'info', 150, true)
  if (held('descent', t.gradeReal < -4, 5)) say('descent', 'Abfahrt – locker kurbeln und erholen.', 'calm', 180)
  if (stale) return
  const cad = tel.cadence ?? 0
  if (held('cadLow', cad > 0 && cad < 65 && t.gradeReal > 2, 15)) say('cadLow', `Trittfrequenz ${cad} am Berg – lieber leichter schalten, das schont die Knie.`, 'info', 150)
  void s
}

// ---------- Start/Stopp (läuft, solange eine Fahrt-Ansicht offen ist) ----------
let timer: ReturnType<typeof setInterval> | null = null
let users = 0
export function startCoach(): () => void {
  users++
  if (!timer) timer = setInterval(tick, 1000)
  // Stimmen laden (Chrome/Electron liefern sie asynchron)
  try { window.speechSynthesis?.getVoices() } catch { /* ohne Sprachausgabe */ }
  return () => {
    users--
    if (users <= 0 && timer) { clearInterval(timer); timer = null; users = 0 }
  }
}
