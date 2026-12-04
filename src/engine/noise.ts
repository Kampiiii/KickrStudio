// Glatter Wertrauschen (value noise) für Gelände und Streckenführung – deterministisch aus einem Startwert,
// ohne die sichtbaren Wiederholungen reiner Sinus-Überlagerungen.

export function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

// 0…1, Zellgröße 1
export function vnoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z)
  const fx = x - ix, fz = z - iz
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz)
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed)
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz
}

// Mehrere Oktaven, 0…1 (meist 0.2…0.8)
export function fbm(x: number, z: number, seed: number, oct = 3): number {
  let sum = 0, amp = 1, f = 1, norm = 0
  for (let k = 0; k < oct; k++) {
    sum += amp * vnoise(x * f, z * f, seed + k * 17)
    norm += amp; amp *= 0.5; f *= 2.03
  }
  return sum / norm
}

// Grate (Bergkämme), 0…1
export function ridged(x: number, z: number, seed: number, oct = 3): number {
  let sum = 0, amp = 1, f = 1, norm = 0
  for (let k = 0; k < oct; k++) {
    const r = 1 - Math.abs(2 * vnoise(x * f, z * f, seed + k * 31) - 1)
    sum += amp * r * r
    norm += amp; amp *= 0.5; f *= 2.1
  }
  return sum / norm
}

// glattes 1D-Rauschen, −1…1
export const noise1 = (s: number, seed: number) => vnoise(s, 0.5, seed) * 2 - 1

export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}
