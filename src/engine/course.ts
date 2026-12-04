// Endlose Strecke: Die Straße wird während der Fahrt nach vorn weiter erzeugt (Startwert je Fahrt → beim
// Umschalten der Ansicht dieselbe Strecke). Die Richtung pendelt um eine Grundrichtung (höchstens ±maxTurn),
// dadurch kreuzt sich die Straße nie selbst. Entlang der Strecke wechseln Abschnitte (Wald, Wiesen, Felder,
// Dorf, See, Windpark).
import { noise1, mulberry32 } from './noise'

export type ZoneType = 'meadow' | 'forest' | 'fields' | 'village' | 'lake' | 'windpark'
export interface Zone { type: ZoneType; s0: number; s1: number; seed: number }
export interface CourseShape { maxTurnDeg: number; wiggleM: number; minRadius: number }

export const DS = 2          // Abstand der Stützpunkte (m)
export const S_START = -400  // Vorlauf vor der Startlinie (gerade)
const FINE = 64, COARSE = 512

const ZONE_LEN: Record<ZoneType, [number, number]> = {
  meadow: [700, 1500], forest: [900, 2200], fields: [900, 1800], village: [550, 850], lake: [750, 1000], windpark: [900, 1500],
}

// ganzzahlige Schlüssel im schnellen Zahlenbereich (±16384 Zellen)
const key = (gx: number, gz: number) => (gx + 16384) * 32768 + (gz + 16384)

export class Course {
  readonly xs: number[] = []
  readonly zs: number[] = []
  readonly th: number[] = []
  readonly zones: Zone[] = []
  private fine = new Map<number, number[]>()
  private coarse = new Map<number, number[]>()
  private theta: number
  private rnd: () => number
  private base: number

  constructor(private seed: number, private shape: CourseShape, private weights: Partial<Record<ZoneType, number>>) {
    this.rnd = mulberry32(seed ^ 0x5bd1e995)
    this.base = this.rnd() * Math.PI * 2
    this.theta = this.target(0)
    // Vorlauf: gerade auf die Startlinie zu
    for (let s = S_START; s <= 0; s += DS) this.push(Math.cos(this.theta) * s, Math.sin(this.theta) * s, this.theta)
    this.zones.push({ type: 'meadow', s0: S_START, s1: 500, seed: seed + 1 })
  }

  get length() { return S_START + (this.xs.length - 1) * DS }

  private target(s: number) {
    // Kurvigkeit wechselt langsam (mal lange Geraden, mal Kurvenstrecken); zwei Wellenlängen für Bögen und Kehren
    const amp = 0.45 + 0.55 * Math.min(1, Math.max(0, noise1(s / 3000, this.seed + 5) * 1.5 + 0.5))
    const w = this.shape.wiggleM
    const n = Math.max(-1, Math.min(1, 1.9 * noise1(s / w, this.seed + 9) + 0.9 * noise1(s / (w * 0.37), this.seed + 13)))
    return this.base + (this.shape.maxTurnDeg * Math.PI / 180) * amp * n
  }

  private push(x: number, z: number, th: number) {
    const i = this.xs.length
    this.xs.push(x); this.zs.push(z); this.th.push(th)
    const kf = key(Math.floor(x / FINE), Math.floor(z / FINE))
    const lf = this.fine.get(kf); if (lf) lf.push(i); else this.fine.set(kf, [i])
    if (i % 16 === 0) {
      const kc = key(Math.floor(x / COARSE), Math.floor(z / COARSE))
      const lc = this.coarse.get(kc); if (lc) lc.push(i); else this.coarse.set(kc, [i])
    }
  }

  // Strecke bis sMax erzeugen
  ensure(sMax: number) {
    const kMax = 1 / this.shape.minRadius
    while (this.length < sMax) {
      const s = this.length + DS
      const k = Math.max(-kMax, Math.min(kMax, (this.target(s) - this.theta) / 40))
      this.theta += k * DS
      const n = this.xs.length - 1
      this.push(this.xs[n] + Math.cos(this.theta) * DS, this.zs[n] + Math.sin(this.theta) * DS, this.theta)
    }
    while (this.zones[this.zones.length - 1].s1 < sMax + 3000) this.addZone()
  }

  private addZone() {
    const last = this.zones[this.zones.length - 1]
    const entries = (Object.entries(this.weights) as [ZoneType, number][])
      // kein Abschnittstyp aus den letzten zwei, Seen seltener hintereinander
      .filter(([t]) => !this.zones.slice(-2).some(z => z.type === t) && !(t === 'lake' && this.zones.slice(-4).some(z => z.type === 'lake')))
    const total = entries.reduce((a, [, w]) => a + w, 0)
    let r = this.rnd() * total
    let type: ZoneType = entries[0]?.[0] ?? 'meadow'
    for (const [t, w] of entries) { if ((r -= w) <= 0) { type = t; break } }
    const [a, b] = ZONE_LEN[type]
    this.zones.push({ type, s0: last.s1, s1: last.s1 + a + this.rnd() * (b - a), seed: Math.floor(this.rnd() * 1e9) })
  }

  zoneAt(s: number): Zone {
    const z = this.zones
    let lo = 0, hi = z.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (z[m].s0 <= s) lo = m; else hi = m - 1 }
    return z[lo]
  }

  // Wert je Abschnitt, an den Grenzen über ±blend m weich überblendet
  blend(s: number, f: (z: Zone) => number, blendM = 100): number {
    const z = this.zoneAt(s)
    const idx = this.zones.indexOf(z)
    const v = f(z)
    if (s - z.s0 < blendM && idx > 0) {
      const t = 0.5 + 0.5 * (s - z.s0) / blendM
      return f(this.zones[idx - 1]) * (1 - t) + v * t
    }
    if (z.s1 - s < blendM && idx < this.zones.length - 1) {
      const t = 0.5 + 0.5 * (z.s1 - s) / blendM
      return f(this.zones[idx + 1]) * (1 - t) + v * t
    }
    return v
  }

  // Position und Richtung an Stelle s (tx/tz = Fahrtrichtung, rx/rz = rechts)
  frame(s: number) {
    const fi = Math.max(0, Math.min(this.xs.length - 1.001, (s - S_START) / DS))
    const i = Math.floor(fi), f = fi - i
    const x = this.xs[i] + (this.xs[i + 1] - this.xs[i]) * f
    const z = this.zs[i] + (this.zs[i + 1] - this.zs[i]) * f
    const th = this.th[i] + (this.th[i + 1] - this.th[i]) * f
    const tx = Math.cos(th), tz = Math.sin(th)
    return { x, z, tx, tz, rx: -tz, rz: tx }
  }

  // Abstand zur Straße und nächste Stelle s (exakt bis ~150 m, weiter weg auf ~16 m genau)
  nearest(x: number, z: number): { d: number; s: number } {
    const n = this.xs.length
    let best = Infinity, bi = 0
    // grob: jeder 16. Stützpunkt
    const qx = Math.floor(x / COARSE), qz = Math.floor(z / COARSE)
    for (let r = 0; r <= 2; r++) {
      for (let gx = qx - r; gx <= qx + r; gx++) for (let gz = qz - r; gz <= qz + r; gz++) {
        if (r && Math.abs(gx - qx) < r && Math.abs(gz - qz) < r) continue
        const l = this.coarse.get(key(gx, gz))
        if (l) for (const i of l) {
          const dx = this.xs[i] - x, dz = this.zs[i] - z
          const d = dx * dx + dz * dz
          if (d < best) { best = d; bi = i }
        }
      }
      if (best <= (r * COARSE) * (r * COARSE)) break
    }
    if (best === Infinity) return { d: 5000, s: this.length }
    if (best > 200 * 200) return { d: Math.sqrt(best) - 8, s: S_START + bi * DS }
    // fein: Strecke zwischen den Stützpunkten
    best = Infinity
    const seg = (i: number) => {
      if (i < 0 || i >= n - 1) return
      const ax = this.xs[i], az = this.zs[i], vx = this.xs[i + 1] - ax, vz = this.zs[i + 1] - az
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz)))
      const dx = ax + vx * t - x, dz = az + vz * t - z
      const d = dx * dx + dz * dz
      if (d < best) { best = d; bi = i + t }
    }
    const cx = Math.floor(x / FINE), cz = Math.floor(z / FINE)
    for (let r = 0; r <= 4; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) for (let gz = cz - r; gz <= cz + r; gz++) {
        if (r && Math.abs(gx - cx) < r && Math.abs(gz - cz) < r) continue
        const l = this.fine.get(key(gx, gz))
        if (l) for (const i of l) { seg(i); seg(i - 1) }
      }
      if (best <= (r * FINE) * (r * FINE)) break
    }
    return { d: Math.sqrt(best), s: S_START + bi * DS }
  }
}
