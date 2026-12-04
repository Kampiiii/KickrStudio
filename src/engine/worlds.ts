// Strecken, Tageszeiten und Grafikstufen für die 3D-Ansicht (Vorlage: WaterRowerStudio).
// Jede Strecke ist ein geschlossener Rundkurs. Die Straße folgt einer sanften Höhenfunktion `road(x, z)`; das Gelände
// liegt neben der Straße zunächst auf derselben Höhe und steigt mit dem Abstand zur Straße an (Hügel, Berge).

export type WorldId = 'hills' | 'forest' | 'alps'
export type TimeId = 'auto' | 'morning' | 'noon' | 'evening' | 'night'
export type QualityId = 'auto' | 'high' | 'normal' | 'low'

export const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

export interface WorldDef {
  id: WorldId
  name: string
  loopM: number                       // Kurslänge (Vielfaches von 1000 m → Kilometertafeln passen)
  roadHalf: number                    // halbe Straßenbreite
  rx: number; rz: number              // Grundform (Ellipse) vor dem Skalieren auf loopM
  wobble: [number, number, number][]  // Amplitude, Frequenz, Phase für Kurven
  road: (x: number, z: number) => number                // Straßenhöhe (Steigungen höchstens ~6 %)
  height: (x: number, z: number, d: number) => number   // Gelände über der Straßenhöhe, d = Abstand zur Straße
  colors: { verge: string; grass: string; grassDark: string; rock: string; snow: string }
  rockLine: number                    // ab dieser Höhe über der Straße Fels
  snowLine: number                    // absolute Schneegrenze
  trees: { perM: number; maxDist: number; maxHeight: number; mix: { PineTree: number; LeafTree: number; BirchTree: number } }
  rocks: number
  fogScale: number                    // Sichtweite
}

// Weiche Hügel, Wertebereich ungefähr 0…1
function hills(x: number, z: number, seed: number) {
  return (9 * (Math.sin(x * 0.009 + 0.4 + seed) * Math.cos(z * 0.011 - 0.8 + seed * 0.7) + 1) +
    5 * Math.sin(x * 0.023 + 1.3 + seed * 1.3) * Math.sin(z * 0.019 + 0.7 - seed) +
    2 * Math.sin(x * 0.061 - z * 0.047 + seed * 2.1)) / 25
}
// Kantige Grate für Berge, Wertebereich 0…1
function ridges(x: number, z: number) {
  const r1 = 1 - Math.abs(Math.sin(x * 0.0065 + Math.cos(z * 0.004) * 1.7))
  const r2 = 1 - Math.abs(Math.sin(z * 0.0083 - x * 0.0031 + 0.9))
  const r3 = 1 - Math.abs(Math.sin((x + z) * 0.019 + 0.4))
  return Math.min(1, 0.5 * r1 * r1 + 0.35 * r2 * r2 + 0.15 * r3)
}

// Flacher Streifen neben der Straße (breiter als ein Geländeraster, damit keine Hügelkante die Straße schneidet),
// danach Anstieg auf Grundhöhe + Hügel
const terrain = (flat: number, riseLen: number, base: number, amp: number, seed: number) =>
  (x: number, z: number, d: number) => smooth(flat, flat + riseLen, d) * (base + amp * hills(x, z, seed))

export const WORLDS: Record<WorldId, WorldDef> = {
  hills: {
    id: 'hills', name: 'Hügelland', loopM: 6000, roadHalf: 3.2, rx: 1150, rz: 640,
    wobble: [[0.1, 3, 0.5], [0.06, 5, 1.7], [0.03, 9, 0.2]],
    road: (x, z) => 10 * Math.sin(x * 0.0021 + 0.5) * Math.cos(z * 0.0026 - 0.3) + 4 * Math.sin(x * 0.0047 + z * 0.0031 + 1.1),
    height: terrain(22, 140, 4, 28, 0),
    colors: { verge: '#8d8a72', grass: '#6f9a4a', grassDark: '#4d7a38', rock: '#8b8b80', snow: '#f4f6f8' },
    rockLine: 30, snowLine: 999,
    trees: { perM: 1.2, maxDist: 380, maxHeight: 45, mix: { PineTree: 0.2, LeafTree: 0.55, BirchTree: 0.25 } },
    rocks: 160, fogScale: 1,
  },
  forest: {
    id: 'forest', name: 'Waldrunde', loopM: 5000, roadHalf: 3.0, rx: 900, rz: 620,
    wobble: [[0.14, 4, 0.3], [0.07, 7, 1.0], [0.04, 11, 2.2]],
    road: (x, z) => 5 * Math.sin(x * 0.0024 + 1.3) * Math.cos(z * 0.0021 + 0.4) + 2 * Math.sin(z * 0.0053 - 0.6),
    height: terrain(20, 120, 3, 22, 2.3),
    colors: { verge: '#7c7560', grass: '#5f8f42', grassDark: '#3f6c30', rock: '#857f74', snow: '#f4f6f8' },
    rockLine: 30, snowLine: 999,
    trees: { perM: 3.2, maxDist: 320, maxHeight: 50, mix: { PineTree: 0.55, LeafTree: 0.25, BirchTree: 0.2 } },
    rocks: 120, fogScale: 0.85,
  },
  alps: {
    id: 'alps', name: 'Alpental', loopM: 8000, roadHalf: 3.2, rx: 1500, rz: 520,
    wobble: [[0.08, 3, 2.0], [0.06, 7, 0.4], [0.03, 12, 1.4]],
    road: (x, z) => 26 * Math.sin(x * 0.0016 + 0.9) * Math.cos(z * 0.0019 - 0.2) + 6 * Math.sin(x * 0.0041 - z * 0.0027),
    height: (() => {
      const base = terrain(22, 160, 8, 26, 5.2)
      return (x: number, z: number, d: number) => base(x, z, d) + smooth(180, 520, d) * (60 + 260 * ridges(x, z)) * (0.75 + 0.25 * smooth(520, 900, d))
    })(),
    colors: { verge: '#8a8678', grass: '#5b7f44', grassDark: '#3d5f33', rock: '#77756f', snow: '#f2f5f8' },
    rockLine: 70, snowLine: 230,
    trees: { perM: 1.6, maxDist: 420, maxHeight: 90, mix: { PineTree: 0.85, LeafTree: 0.0, BirchTree: 0.15 } },
    rocks: 320, fogScale: 1.6,
  },
}

export interface TimeDef {
  id: Exclude<TimeId, 'auto'>
  name: string
  skyTop: string; skyHorizon: string
  sunDir: [number, number, number]; sunColor: string; sunIntensity: number; sunDisc: number
  hemiSky: string; hemiGround: string; hemiIntensity: number
  fogNear: number; fogFar: number
  stars: number; clouds: string; cloudOpacity: number
}

export const TIMES: Record<Exclude<TimeId, 'auto'>, TimeDef> = {
  morning: {
    id: 'morning', name: 'Morgen', skyTop: '#6fa6d8', skyHorizon: '#f1d8bd',
    sunDir: [-0.55, 0.22, -0.8], sunColor: '#ffd2a0', sunIntensity: 2.0, sunDisc: 1,
    hemiSky: '#e3e8f0', hemiGround: '#4d5a3c', hemiIntensity: 1.3,
    fogNear: 120, fogFar: 800, stars: 0, clouds: '#fff0e2', cloudOpacity: 0.85,
  },
  noon: {
    id: 'noon', name: 'Mittag', skyTop: '#5d9fd8', skyHorizon: '#cfe3ee',
    sunDir: [0.45, 0.8, 0.35], sunColor: '#fff4dc', sunIntensity: 2.2, sunDisc: 1,
    hemiSky: '#dceeff', hemiGround: '#4a5a3a', hemiIntensity: 1.6,
    fogNear: 160, fogFar: 900, stars: 0, clouds: '#ffffff', cloudOpacity: 0.9,
  },
  evening: {
    id: 'evening', name: 'Abend', skyTop: '#3d4d86', skyHorizon: '#f0995e',
    sunDir: [0.78, 0.1, 0.6], sunColor: '#ff9450', sunIntensity: 1.7, sunDisc: 1.3,
    hemiSky: '#c7a8c4', hemiGround: '#3c3a33', hemiIntensity: 1.0,
    fogNear: 120, fogFar: 780, stars: 0, clouds: '#ffb488', cloudOpacity: 0.9,
  },
  night: {
    id: 'night', name: 'Nacht', skyTop: '#060c22', skyHorizon: '#1b2a4c',
    sunDir: [-0.35, 0.45, 0.6], sunColor: '#a9c2ff', sunIntensity: 0.85, sunDisc: 0.6,
    hemiSky: '#4a5d8c', hemiGround: '#151a16', hemiIntensity: 0.85,
    fogNear: 90, fogFar: 650, stars: 1, clouds: '#3a4560', cloudOpacity: 0.5,
  },
}

export function resolveTime(t: TimeId, date = new Date()): TimeDef {
  if (t !== 'auto') return TIMES[t]
  const h = date.getHours() + date.getMinutes() / 60
  if (h >= 5.5 && h < 9.5) return TIMES.morning
  if (h >= 9.5 && h < 16.5) return TIMES.noon
  if (h >= 16.5 && h < 19.5) return TIMES.evening
  return TIMES.night
}

export interface QualityDef { antialias: boolean; maxPixelRatio: number; treeFactor: number; adaptive: boolean; clouds: boolean }
export const QUALITY: Record<QualityId, QualityDef> = {
  auto: { antialias: true, maxPixelRatio: 1.5, treeFactor: 1, adaptive: true, clouds: true },
  high: { antialias: true, maxPixelRatio: 1.5, treeFactor: 1, adaptive: false, clouds: true },
  normal: { antialias: true, maxPixelRatio: 1, treeFactor: 0.7, adaptive: false, clouds: true },
  low: { antialias: false, maxPixelRatio: 0.75, treeFactor: 0.4, adaptive: false, clouds: false },
}

export const WORLD_OPTIONS: [WorldId, string][] = [['hills', 'Hügelland · 6 km'], ['forest', 'Waldrunde · 5 km'], ['alps', 'Alpental · 8 km']]
export const TIME_OPTIONS: [TimeId, string][] = [['auto', 'Tageszeit: wie draußen'], ['morning', 'Morgen'], ['noon', 'Mittag'], ['evening', 'Abend'], ['night', 'Nacht']]
export const QUALITY_OPTIONS: [QualityId, string][] = [['auto', 'Grafik: automatisch'], ['high', 'Grafik: hoch'], ['normal', 'Grafik: normal'], ['low', 'Grafik: sparsam']]

// Auswahl pro Windows-Konto merken (ohne Speicher gelten die Standardwerte)
const read = <T extends string>(key: string, allowed: readonly T[], def: T): T => {
  try {
    const v = localStorage.getItem(key) as T | null
    return v && allowed.includes(v) ? v : def
  } catch { return def }
}
export interface ViewPrefs { world: WorldId; time: TimeId; quality: QualityId }
export function loadViewPrefs(): ViewPrefs {
  return {
    world: read('ks-world', ['hills', 'forest', 'alps'] as const, 'hills'),
    time: read('ks-time', ['auto', 'morning', 'noon', 'evening', 'night'] as const, 'auto'),
    quality: read('ks-quality', ['auto', 'high', 'normal', 'low'] as const, 'auto'),
  }
}
export function saveViewPrefs(p: ViewPrefs) {
  try {
    localStorage.setItem('ks-world', p.world)
    localStorage.setItem('ks-time', p.time)
    localStorage.setItem('ks-quality', p.quality)
  } catch { /* ohne Speicher weiter */ }
}
