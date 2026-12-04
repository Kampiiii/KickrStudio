import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createWorld, type WorldHandle } from '../engine/world'
import { CoachBubble } from './CoachBubble'
import { loadViewPrefs, saveViewPrefs, WORLD_OPTIONS, TIME_OPTIONS, QUALITY_OPTIONS, type ViewPrefs } from '../engine/worlds'

// Container für die 3D-Szene; children werden als HUD darübergelegt.
// Unten rechts: Strecke, Tageszeit und Grafikstufe (pro Windows-Konto gemerkt).
export function RideWorld3D({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const world = useRef<WorldHandle | null>(null)
  const [prefs, setPrefs] = useState<ViewPrefs>(loadViewPrefs)
  const [loading, setLoading] = useState(true)

  // Strecke/Grafik ändern → Welt neu aufbauen; Tageszeit wird live umgeschaltet
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setLoading(true)
    let handle: WorldHandle | null = null
    // ein Bild Zeit lassen, damit „Lädt …“ sichtbar ist, bevor das Gelände berechnet wird
    const t = setTimeout(() => {
      try { handle = createWorld(el, { ...loadViewPrefs(), world: prefs.world, quality: prefs.quality }) } catch (e) { console.error('3D-Ansicht', e) }
      world.current = handle
      setLoading(false)
    }, 30)
    return () => { clearTimeout(t); handle?.dispose(); world.current = null }
  }, [prefs.world, prefs.quality])

  useEffect(() => { world.current?.setTime(prefs.time) }, [prefs.time])

  const update = (patch: Partial<ViewPrefs>) => setPrefs(p => { const n = { ...p, ...patch }; saveViewPrefs(n); return n })

  return (
    <div className="world3d">
      <div ref={ref} className="world3d-canvas" />
      {loading && <div className="world3d-loading">Lädt Landschaft …</div>}
      <div className="world3d-hud">{children}</div>
      {!loading && <CoachBubble variant="3d" />}
      <div className="world3d-prefs">
        <select value={prefs.world} onChange={e => update({ world: e.target.value as ViewPrefs['world'] })} title="Strecke">
          {WORLD_OPTIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select value={prefs.time} onChange={e => update({ time: e.target.value as ViewPrefs['time'] })} title="Tageszeit">
          {TIME_OPTIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select value={prefs.quality} onChange={e => update({ quality: e.target.value as ViewPrefs['quality'] })} title="Grafik – „automatisch“ passt die Auflösung an die Bildrate an">
          {QUALITY_OPTIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
    </div>
  )
}
