// Landschaften, Tageszeiten und Grafikstufen für die 3D-Ansicht (Vorlage: WaterRowerStudio).
// Die Strecke ist endlos (course.ts). Die Straße folgt einer sanften Höhenfunktion `road(x, z)`; das Gelände liegt
// neben der Straße zunächst auf derselben Höhe und steigt mit dem Abstand zur Straße an (Hügel, Berge).
import { fbm, ridged, vnoise } from './noise'
import type { CourseShape, ZoneType } from './course'

export type WorldId = 'hills' | 'forest' | 'alps'
export type TimeId = 'auto' | 'morning' | 'noon' | 'evening' | 'night'
export type QualityId = 'auto' | 'high' | 'normal' | 'low'

export const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

export interface WorldDef {
  id: WorldId
  name: string
  roadHalf: number                    // halbe Straßenbreite
  course: CourseShape                 // Kurven der Straße
  zones: Partial<Record<ZoneType, number>>  // Häufigkeit der Abschnitte
  road: (x: number, z: number) => number                // Straßenhöhe (Steigungen meist unter 6 %)
  height: (x: number, z: number, d: number) => number   // Gelände über der Straßenhöhe, d = Abstand zur Straße
  colors: { verge: string; grass: string; grassDark: string; rock: string; snow: string }
  rockLine: number                    // ab dieser Höhe über der Straße Fels
  snowLine: number                    // absolute Schneegrenze
  // Bäume je m²: nah an der Straße (× Abschnitt) und weiter weg (in Waldflecken)
  trees: { near: number; far: number; patch: number; maxHeight: number; mix: { PineTree: number; LeafTree: number; BirchTree: number } }
  fogScale: number                    // Sichtweite
}

// Flacher Streifen neben der Straße, danach Anstieg auf Grundhöhe + Hügel
const terrain = (flat: number, riseLen: number, base: number, amp: number, seed: number, scale = 260) =>
  (x: number, z: number, d: number) => smooth(flat, flat + riseLen, d) * (base + amp * Math.max(0, fbm(x / scale, z / scale, seed) * 1.5 - 0.25))

export const WORLDS: Record<WorldId, WorldDef> = {
  hills: {
    id: 'hills', name: 'Hügelland', roadHalf: 3.2,
    course: { maxTurnDeg: 70, wiggleM: 420, minRadius: 55 },
    zones: { meadow: 2, fields: 3, village: 2, forest: 1.5, lake: 1, windpark: 1.2 },
    road: (x, z) => 44 * (fbm(x / 900, z / 900, 11, 2) - 0.5) + 5 * (vnoise(x / 260, z / 260, 12) - 0.5),
    height: terrain(22, 140, 4, 28, 3),
    colors: { verge: '#8d8a72', grass: '#6f9a4a', grassDark: '#4d7a38', rock: '#8b8b80', snow: '#f4f6f8' },
    rockLine: 30, snowLine: 999,
    trees: { near: 0.003, far: 0.002, patch: 0.47, maxHeight: 45, mix: { PineTree: 0.2, LeafTree: 0.55, BirchTree: 0.25 } },
    fogScale: 1,
  },
  forest: {
    id: 'forest', name: 'Waldland', roadHalf: 3.0,
    course: { maxTurnDeg: 70, wiggleM: 300, minRadius: 40 },
    zones: { forest: 4, meadow: 1.5, village: 1.5, lake: 1.5, fields: 0.8 },
    road: (x, z) => 22 * (fbm(x / 750, z / 750, 21, 2) - 0.5) + 3 * (vnoise(x / 220, z / 220, 22) - 0.5),
    height: terrain(20, 120, 3, 22, 7),
    colors: { verge: '#7c7560', grass: '#5f8f42', grassDark: '#3f6c30', rock: '#857f74', snow: '#f4f6f8' },
    rockLine: 30, snowLine: 999,
    trees: { near: 0.0045, far: 0.0035, patch: 0.36, maxHeight: 50, mix: { PineTree: 0.55, LeafTree: 0.25, BirchTree: 0.2 } },
    fogScale: 0.85,
  },
  alps: {
    id: 'alps', name: 'Alpental', roadHalf: 3.2,
    course: { maxTurnDeg: 55, wiggleM: 550, minRadius: 60 },
    zones: { meadow: 2.5, forest: 2.5, village: 1.5, lake: 1.2 },
    road: (x, z) => 100 * (fbm(x / 1600, z / 1600, 31, 2) - 0.5) + 8 * (vnoise(x / 320, z / 320, 32) - 0.5),
    height: (() => {
      const base = terrain(22, 160, 8, 26, 13)
      return (x: number, z: number, d: number) => base(x, z, d) + smooth(180, 520, d) * (60 + 300 * ridged(x / 900, z / 900, 17)) * (0.75 + 0.25 * smooth(520, 900, d))
    })(),
    colors: { verge: '#8a8678', grass: '#5b7f44', grassDark: '#3d5f33', rock: '#77756f', snow: '#f2f5f8' },
    rockLine: 70, snowLine: 230,
    trees: { near: 0.0024, far: 0.0022, patch: 0.45, maxHeight: 90, mix: { PineTree: 0.85, LeafTree: 0.0, BirchTree: 0.15 } },
    fogScale: 1.6,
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

export const WORLD_OPTIONS: [WorldId, string][] = [['hills', 'Hügelland'], ['forest', 'Waldland'], ['alps', 'Alpental']]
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
