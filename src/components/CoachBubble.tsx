import { useEffect, useState } from 'react'
import { useApp } from '../state'
import { getCoachTalk } from '../engine/coach'

const SHOW_MS = 8000

// Sprechblase des Coachs: in der 3D-Ansicht über dem Coach-Rad (bzw. oben rechts, wenn er nicht im Bild ist),
// in der Zahlen-Ansicht als Zeile.
export function CoachBubble({ variant }: { variant: '3d' | 'line' }) {
  const { coachMsg, player } = useApp()
  const [, setTick] = useState(0)
  // nach Ablauf ausblenden, auch wenn sich sonst nichts ändert
  useEffect(() => {
    if (!coachMsg) return
    const left = SHOW_MS - (Date.now() - coachMsg.ts)
    if (left <= 0) return
    const t = setTimeout(() => setTick(n => n + 1), left + 50)
    return () => clearTimeout(t)
  }, [coachMsg])
  if (!coachMsg || getCoachTalk() === 'off' || player.status === 'idle') return null
  if (Date.now() - coachMsg.ts > SHOW_MS) return null
  if (variant === 'line') {
    return (
      <div key={coachMsg.id} className={`coach-line tone-${coachMsg.tone}`}>
        <span className="coach-avatar">🚴</span>
        <span><b>Coach:</b> {coachMsg.text}</span>
      </div>
    )
  }
  return (
    <div key={coachMsg.id} className={`coach-bubble3d tone-${coachMsg.tone}`}>
      <span className="coach-who">Coach</span>
      {coachMsg.text}
    </div>
  )
}
