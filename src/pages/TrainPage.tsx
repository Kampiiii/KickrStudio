import { useEffect, useMemo, useState } from 'react'
import { useApp, setState, showToast } from '../state'
import { bridge, stravaReady as isStravaReady } from '../bridge'
import { connectTrainer, connectHr, disconnectTrainer, disconnectHr } from '../ble/manager'
import { startWorkout, pauseWorkout, resumeWorkout, skipSegment, trim, dismissSummary, setFreerideTarget } from '../engine/player'
import EndButton from '../components/EndButton'
import RouteMap, { hasGps } from '../components/RouteMap'
import TourRideView from './TourRideView'
import { expandSegments, fmtDuration, targetPctAt, zoneColor, workoutDuration } from '../engine/model'
import { computeSummary } from '../engine/metrics'
import { runCloudSync } from '../engine/cloudSync'
import WorkoutGraph from '../components/WorkoutGraph'
import SummaryView from '../components/SummaryView'
import TrainerCard from '../components/TrainerCard'
import { RideWorld3D } from '../components/RideWorld3D'
import { rideInfo } from '../engine/world'
import { CoachBubble } from '../components/CoachBubble'
import { startCoach, getCoachTalk, setCoachTalk, COACH_TALK_LABEL, type CoachTalk } from '../engine/coach'
import { getCoachRideMode, setCoachRideMode, currentCoachRide, COACH_RIDE_LABEL, type CoachRideMode } from '../engine/coachRide'

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function smoothPower(samples: { power: number }[], current: number | null, windowSec: number): number | null {
  if (current == null) return null
  const vals = samples.slice(-Math.max(1, windowSec - 1)).map(s => s.power)
  vals.push(current)
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)
}

export default function TrainPage() {
  const app = useApp()
  const { player, settings, telemetry } = app
  if (!settings) return null

  if (player.status === 'finished' && app.lastFinished) return <FinishedView />
  if (player.status === 'riding' || player.status === 'paused') return player.tour ? <TourRideView /> : <RidingView />
  return <IdleView />
}

// ---------- Vor dem Training ----------
function IdleView() {
  const app = useApp()
  const { settings, workouts, queued, selectedWorkout } = app
  const todayEntry = useMemo(() => app.plan.find(e => e.date === todayIso() && e.kind === 'workout'), [app.plan])
  const todayWorkout = todayEntry ? workouts.find(w => w.id === todayEntry.workoutId) : null
  const workout = selectedWorkout || (queued ? queued.workout : null) || todayWorkout || workouts.find(w => w.id === 'builtin-grundlage-50') || workouts[0]
  const steps = useMemo(() => workout ? expandSegments(workout.segments) : [], [workout])
  const trainerReady = app.trainerState === 'connected'

  return (
    <div>
      <div className="page-title">Training <span className="sub">FTP {settings!.ftp} W</span></div>

      {app.recoveredDraft && <RecoveredDraftBanner draft={app.recoveredDraft} />}

      <TrainerCard />

      {queued && (
        <div className="queued-banner">
          <span style={{ fontSize: 20 }}>✨</span>
          <div style={{ flex: 1 }}>
            <b>Von Claude vorgeschlagen: {queued.workout.name}</b>
            <div className="hint">{queued.note || queued.workout.description}</div>
          </div>
          <button className="btn primary" onClick={() => setState({ selectedWorkout: queued.workout })}>Auswählen</button>
          <button className="btn small" onClick={async () => { await bridge.clearQueuedWorkout(); setState({ queued: null }) }}>✕</button>
        </div>
      )}

      {!queued && todayEntry && todayWorkout && !selectedWorkout && (
        <div className="queued-banner">
          <span style={{ fontSize: 20 }}>🗓️</span>
          <div style={{ flex: 1 }}>
            <b>Heute geplant: {todayWorkout.name}</b>
            {todayEntry.note && <div className="hint">{todayEntry.note}</div>}
          </div>
          <button className="btn primary" onClick={() => setState({ selectedWorkout: todayWorkout })}>Auswählen</button>
          <button className="btn small" onClick={() => setState({ page: 'plan' })}>Plan öffnen</button>
        </div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h3 style={{ fontSize: 16 }}>{workout?.name || 'Kein Workout gewählt'}</h3>
            <div className="hint">{workout?.description}</div>
          </div>
          <div className="row">
            <span className="hint">{workout && workout.kind !== 'freeride' ? `${fmtDuration(workoutDuration(workout))}` : ''}</span>
            <button className="btn" onClick={() => setState({ page: 'workouts' })}>Programm wählen …</button>
          </div>
        </div>
        {workout && <WorkoutGraph steps={steps} zones={settings!.powerZones} />}
      </div>

      <div className="row wrap" style={{ marginBottom: 16 }}>
        <ConnectButtons />
        <div style={{ flex: 1 }} />
        <button
          className="btn primary big"
          disabled={!workout || !trainerReady}
          title={trainerReady ? '' : 'Zuerst Trainer verbinden'}
          onClick={() => workout && startWorkout(workout)}
        >▶ Workout starten</button>
      </div>
      {!trainerReady && <div className="hint">Verbinde zuerst den Kickr (oder den Simulator zum Testen), dann kann es losgehen.</div>}
    </div>
  )
}

function RecoveredDraftBanner({ draft }: { draft: import('../bridge').DraftSession }) {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const startedNice = new Date(draft.startedAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

  const restore = async () => {
    setBusy(true)
    const settings = app.settings!
    const summary = computeSummary(draft.samples, draft.ftpAtTime, settings.powerZones)
    await bridge.saveSession({
      id: '', name: draft.name + ' (wiederhergestellt)', workoutId: draft.workoutId,
      startedAt: draft.startedAt, durationSec: draft.samples.length, ftpAtTime: draft.ftpAtTime,
      summary, samples: draft.samples,
    })
    await bridge.clearDraftSession()
    setState({ recoveredDraft: null, sessions: await bridge.listSessions() })
    showToast('Einheit wiederhergestellt und im Verlauf gespeichert.')
  }

  const discard = async () => {
    await bridge.clearDraftSession()
    setState({ recoveredDraft: null })
  }

  return (
    <div className="banner" style={{ borderColor: 'var(--accent-dim)', color: 'var(--text)', background: 'rgba(62,207,142,0.08)' }}>
      <span style={{ fontSize: 18 }}>💾</span>
      <div style={{ flex: 1 }}>
        <b>Unterbrochene Einheit gefunden: {draft.name}</b>
        <div className="hint">Gestartet {startedNice} · {fmtDuration(draft.samples.length)} aufgezeichnet, bevor die App unerwartet geschlossen wurde.</div>
      </div>
      <button className="btn small primary" disabled={busy} onClick={restore}>Wiederherstellen</button>
      <button className="btn small" disabled={busy} onClick={discard}>Verwerfen</button>
    </div>
  )
}

export function ConnectButtons() {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const t = app.trainerState, h = app.hrState

  const doConnect = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (e) {
      const msg = String((e as Error)?.message || e)
      if (!/cancelled|canceled|User cancelled/i.test(msg)) showToast('Verbindung fehlgeschlagen: ' + msg, 'err')
    } finally { setBusy(false) }
  }

  return (
    <>
      {t === 'connected'
        ? <button className="btn" onClick={disconnectTrainer}><span className="status-dot connected" /> {app.trainerName} ✕</button>
        : <button className="btn" disabled={busy || t === 'connecting'} onClick={() => doConnect(() => connectTrainer(false))}>🚴 Trainer verbinden</button>}
      {h === 'connected'
        ? <button className="btn" onClick={disconnectHr}><span className="status-dot connected" /> {app.hrName} ✕</button>
        : <button className="btn" disabled={busy || h === 'connecting'} onClick={() => doConnect(() => connectHr(false))}>❤️ HF-Gurt verbinden</button>}
      {t !== 'connected' && (
        <button className="btn small" disabled={busy} onClick={() => doConnect(async () => { await connectTrainer(true); await connectHr(true) })}>Simulator</button>
      )}
    </>
  )
}

// ---------- Während der Fahrt ----------
function RidingView() {
  const app = useApp()
  const { player, settings, telemetry } = app
  const p = player
  const ftp = settings!.ftp
  const { step } = targetPctAt(p.steps, p.elapsed)
  const isFreeride = step?.freeride || p.workout?.kind === 'freeride'
  const total = p.steps.length ? p.steps[p.steps.length - 1].endSec : 0
  const stepRemain = step ? step.endSec - p.elapsed : 0
  const nextStep = step ? p.steps[p.steps.indexOf(step) + 1] : null
  const displayPower = smoothPower(p.samples, telemetry.power, settings!.erg.smoothingSec)
  const pctOfFtp = displayPower != null ? (displayPower / ftp) * 100 : 0
  const hrPct = telemetry.hr != null ? (telemetry.hr / settings!.hrMax) * 100 : null

  // Live-Kennzahlen grob (jede Sekunde neu ist ok bei <2h Samples)
  const live = useMemo(() => {
    const powers = p.samples.map(s => s.power)
    const avg = powers.length ? Math.round(powers.reduce((a, b) => a + b, 0) / powers.length) : 0
    const kj = Math.round(powers.reduce((a, b) => a + b, 0) / 1000)
    return { avg, kj }
  }, [p.samples.length])

  const [view3d, setView3d] = useState(() => { try { return localStorage.getItem('ks-view3d') === '1' } catch { return false } })
  const toggleView = () => setView3d(v => { try { localStorage.setItem('ks-view3d', v ? '0' : '1') } catch { /* ohne Speicher */ } return !v })
  const virt = rideInfo()
  useEffect(() => startCoach(), [])
  const [talk, setTalk] = useState<CoachTalk>(getCoachTalk)
  const [coachMode, setCoachMode] = useState<CoachRideMode>(getCoachRideMode)
  const gap = virt.coachGapM == null ? null : Math.round(virt.coachGapM)

  return (
    <div>
      {app.dataStale && <div className="banner">⚠ Keine Daten vom Trainer seit &gt;5 s — Verbindung prüfen.</div>}
      {p.status === 'paused' && (
        <div className="banner" style={{ borderColor: 'var(--yellow)', color: 'var(--yellow)', background: 'rgba(232,197,71,0.08)' }}>
          ⏸ Pausiert{p.pausedByDisconnect ? ' — Trainer-Verbindung verloren, Reconnect läuft …' : ''}
        </div>
      )}

      <div className="card" style={{ marginBottom: 14, padding: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8, fontSize: 13 }}>
          <b>{p.workout?.name}</b>
          <span className="hint">{fmtDuration(p.elapsed)} / {fmtDuration(total)}</span>
        </div>
        <WorkoutGraph steps={p.steps} zones={settings!.powerZones} elapsed={p.elapsed} samples={p.samples} ftp={ftp} height={110} />
      </div>

      {view3d ? (
        <RideWorld3D>
          <div className="hud-tile hero">
            <div className="label">Leistung</div>
            <div className="value" style={{ color: displayPower != null ? zoneColor(pctOfFtp, settings!.powerZones) : undefined }}>{displayPower ?? '–'}</div>
            <div className="sub">Ziel {p.currentTarget} W · {Math.round(pctOfFtp)} % FTP</div>
          </div>
          <div className="hud-tile">
            <div className="label">Trittfrequenz</div>
            <div className="value">{telemetry.cadence ?? '–'}</div>
            <div className="sub">rpm</div>
          </div>
          <div className="hud-tile">
            <div className="label">Herzfrequenz</div>
            <div className="value" style={{ color: telemetry.hr != null ? 'var(--red)' : undefined }}>{telemetry.hr ?? '–'}</div>
            <div className="sub">{hrPct != null ? `${Math.round(hrPct)} % HFmax` : 'bpm'}</div>
          </div>
          <div className="hud-tile">
            <div className="label">{step?.label || 'Segment'}</div>
            <div className="value">{fmtDuration(stepRemain)}</div>
            <div className="sub">{nextStep ? `Danach: ${nextStep.freeride ? 'frei' : Math.round(nextStep.startPct) + ' %'}` : 'Letztes Segment'}</div>
          </div>
          <div className="hud-tile" title="Virtuelle Strecke: aus Leistung, Gewicht und Steigung berechnet">
            <div className="label">Tempo · Strecke</div>
            <div className="value">{virt.speedKmh.toFixed(1)}</div>
            <div className="sub">km/h · {(virt.distM / 1000).toFixed(2)} km · {virt.gradePct >= 0 ? '+' : ''}{virt.gradePct.toFixed(1)} %</div>
          </div>
          {gap != null ? (
            <div className="hud-tile" title={`Coach fährt: ${virt.coachLabel}`}>
              <div className="label">Coach</div>
              <div className="value" style={{ color: gap >= 0 ? 'var(--accent)' : 'var(--orange)' }}>{gap > 0 ? '+' : gap < 0 ? '−' : ''}{Math.abs(gap)}</div>
              <div className="sub">m {gap > 0 ? 'vorn' : gap < 0 ? 'zurück' : 'gleichauf'} · {virt.coachLabel}</div>
            </div>
          ) : coachMode === 'best' && (
            <div className="hud-tile">
              <div className="label">Coach</div>
              <div className="sub" style={{ maxWidth: 150 }}>{currentCoachRide()?.label === 'lädt …' ? 'lädt Bestleistung …' : 'Noch keine vollständige Fahrt dieses Programms – der Coach fährt ab dem nächsten Mal mit.'}</div>
            </div>
          )}
        </RideWorld3D>
      ) : (
      <>
      <CoachBubble variant="line" />
      <div className="tile-grid" style={{ marginBottom: 14 }}>
        <div className="tile hero">
          <div className="zonebar" style={{ background: zoneColor(pctOfFtp, settings!.powerZones) }} />
          <div className="label">Leistung ({settings!.erg.smoothingSec}s)</div>
          <div className="value">{displayPower ?? '–'}<span className="unit">W</span></div>
          <div className="sub">Ziel {p.currentTarget} W · {Math.round(pctOfFtp)} % FTP{p.trimPct !== 0 ? ` · Trim ${p.trimPct > 0 ? '+' : ''}${p.trimPct} %` : ''}</div>
        </div>
        <div className="tile">
          <div className="label">Trittfrequenz</div>
          <div className="value">{telemetry.cadence ?? '–'}<span className="unit">rpm</span></div>
        </div>
        <div className="tile">
          {hrPct != null && <div className="zonebar" style={{ background: hrPct > 90 ? 'var(--red)' : hrPct > 80 ? 'var(--orange)' : hrPct > 70 ? 'var(--yellow)' : 'var(--blue)' }} />}
          <div className="label">Herzfrequenz</div>
          <div className="value">{telemetry.hr ?? '–'}<span className="unit">bpm</span></div>
          {hrPct != null && <div className="sub">{Math.round(hrPct)} % HFmax</div>}
        </div>
        <div className="tile">
          <div className="label">{step?.label || 'Segment'}</div>
          <div className="value">{fmtDuration(stepRemain)}</div>
          <div className="sub">{nextStep ? `Danach: ${nextStep.label} (${nextStep.freeride ? 'frei' : Math.round(nextStep.startPct) + ' %'})` : 'Letztes Segment'}</div>
        </div>
        <div className="tile">
          <div className="label">Ø Leistung · Arbeit</div>
          <div className="value" style={{ fontSize: 30 }}>{live.avg}<span className="unit">W</span></div>
          <div className="sub">{live.kj} kJ</div>
        </div>
      </div>
      </>
      )}

      {isFreeride && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="row">
            <span style={{ fontSize: 13, color: 'var(--text-dim)', minWidth: 120 }}>ERG-Zielwert: <b style={{ color: 'var(--text)' }}>{p.freerideTarget} W</b></span>
            <input type="range" min={50} max={Math.max(400, Math.round(settings!.ftp * 1.8))} step={5}
              value={p.freerideTarget} onChange={e => setFreerideTarget(Number(e.target.value))} />
            <button className="btn small" onClick={() => setFreerideTarget(p.freerideTarget - 10)}>−10</button>
            <button className="btn small" onClick={() => setFreerideTarget(p.freerideTarget + 10)}>+10</button>
          </div>
        </div>
      )}

      <div className="row wrap">
        {p.status === 'riding'
          ? <button className="btn big" onClick={() => pauseWorkout(false)}>⏸ Pause</button>
          : <button className="btn primary big" onClick={resumeWorkout}>▶ Weiter</button>}
        {!isFreeride && <>
          <button className="btn" onClick={() => trim(-settings!.erg.trimStepPct)}>− {settings!.erg.trimStepPct} %</button>
          <button className="btn" onClick={() => trim(settings!.erg.trimStepPct)}>+ {settings!.erg.trimStepPct} %</button>
          <button className="btn" onClick={skipSegment}>⏭ Segment überspringen</button>
        </>}
        <div style={{ flex: 1 }} />
        <div className="coach-controls">
          <select value={talk} title="Hinweise des Coachs während der Fahrt"
            onChange={e => { const t = e.target.value as CoachTalk; setCoachTalk(t); setTalk(t) }}>
            {(Object.keys(COACH_TALK_LABEL) as CoachTalk[]).map(k => <option key={k} value={k}>{COACH_TALK_LABEL[k]}</option>)}
          </select>
          {view3d && (
            <select value={coachMode} title="Wie der Coach in der 3D-Ansicht mitfährt"
              onChange={e => { const m = e.target.value as CoachRideMode; setCoachRideMode(m); setCoachMode(m) }}>
              {(Object.keys(COACH_RIDE_LABEL) as CoachRideMode[]).map(k => <option key={k} value={k}>Mitfahrer: {COACH_RIDE_LABEL[k]}</option>)}
            </select>
          )}
        </div>
        <button className="btn small" onClick={toggleView}>{view3d ? '🔢 Zahlen-Ansicht' : '🏞 3D-Ansicht'}</button>
        <EndButton />
      </div>
    </div>
  )
}

// ---------- Nach dem Training ----------
function FinishedView() {
  const app = useApp()
  const session = app.lastFinished!
  const [uploading, setUploading] = useState(false)
  const [uploaded, setUploaded] = useState<number | null>(session.stravaActivityId ?? null)
  const stravaReady = isStravaReady(app.settings)
  const [cloudBusy, setCloudBusy] = useState(false)
  const [cloudDone, setCloudDone] = useState(!!session.cloudSyncedAt)

  const upload = async () => {
    setUploading(true)
    const res = await bridge.stravaUpload(session.id)
    setUploading(false)
    if (res.ok) {
      setUploaded(res.activityId ?? null)
      showToast(res.activityId ? 'Bei Strava hochgeladen ✓' : 'Hochgeladen – Strava verarbeitet noch.')
    } else showToast(res.error || 'Upload fehlgeschlagen', 'err')
  }

  const acceptFtp = async () => {
    const s = app.settings!
    const newFtp = app.ftpSuggestion!
    const updated = { ...s, ftp: newFtp, ftpHistory: [...s.ftpHistory, { date: new Date().toISOString().slice(0, 10), ftp: newFtp }] }
    await bridge.setSettings(updated)
    setState({ settings: updated, ftpSuggestion: null })
    showToast(`FTP auf ${newFtp} W aktualisiert.`)
  }

  return (
    <div>
      <div className="page-title">Geschafft! <span className="sub">{session.name}</span></div>

      {app.ftpSuggestion && (
        <div className="queued-banner">
          <span style={{ fontSize: 20 }}>📈</span>
          <div style={{ flex: 1 }}>
            <b>Neue FTP-Schätzung: {app.ftpSuggestion} W</b>
            <div className="hint">75 % deiner besten Minutenleistung ({session.summary.best60s} W). Aktuelle FTP: {app.settings!.ftp} W.</div>
          </div>
          <button className="btn primary" onClick={acceptFtp}>Übernehmen</button>
          <button className="btn" onClick={() => setState({ ftpSuggestion: null })}>Behalten</button>
        </div>
      )}

      <SummaryView session={session} zones={app.settings!.powerZones} />
      {hasGps(session.samples) && <div className="card" style={{ marginTop: 14 }}><RouteMap samples={session.samples} /></div>}

      <div className="row wrap" style={{ marginTop: 16 }}>
        <button className="btn primary big" disabled={uploading || !stravaReady || uploaded != null} onClick={upload}>
          {uploading ? 'Lade hoch …' : uploaded != null ? '✓ Bei Strava' : '⬆ An Strava senden'}
        </button>
        {uploaded != null && (
          <button className="btn" onClick={() => bridge.openExternal(`https://www.strava.com/activities/${uploaded}`)}>Bei Strava öffnen ↗</button>
        )}
        {!stravaReady && <span className="hint">Strava in den Settings verbinden für direkten Upload.</span>}
        <button className="btn big" disabled={cloudBusy || cloudDone} onClick={async () => {
          setCloudBusy(true)
          const r = await runCloudSync()
          setCloudBusy(false)
          if (r.ok) setCloudDone(true)
        }}>{cloudBusy ? 'Synchronisiere …' : cloudDone ? '✓ In der Cloud' : '☁ An Cloud senden'}</button>
        <button className="btn big" onClick={async () => {
          const r = await bridge.exportTcx(session.id)
          if (r.ok) showToast('TCX gespeichert: ' + r.filePath)
          else if (!r.canceled) showToast(r.error || 'Export fehlgeschlagen', 'err')
        }}>💾 TCX exportieren</button>
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={dismissSummary}>Fertig</button>
      </div>
    </div>
  )
}
