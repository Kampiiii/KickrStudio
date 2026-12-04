// 3D-Welt fürs Radtraining (Stufe 1): Rundkurs mit Straße, Gelände, Bäumen, Kilometertafeln, Start/Ziel-Bogen,
// Rad mit Fahrer und Verfolgerkamera. Vorlage ist die Ruderwelt aus WaterRowerStudio (Wasser → Straße, Boot → Rad).
// Die Szene liest den Zustand selbst (getState) – React rendert dafür nichts neu.
//
// Strecke und Tempo sind virtuell: Aus der gemessenen Leistung, der Steigung an der aktuellen Stelle und dem
// Gewicht rechnet das Physikmodell aus tour.ts die Geschwindigkeit. Im ERG-Modus ändert die Steigung nur das
// Tempo im Bild, nicht den Widerstand am Trainer.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import sceneryUrl from '../assets/scenery.glb?inline'
import { getState } from '../state'
import { nextSpeed, RIDER } from './tour'
import { BikeRig, BIKE_WHEEL_RADIUS } from './bike'
import { WORLDS, QUALITY, resolveTime, type WorldDef, type WorldId, type TimeId, type QualityId } from './worlds'
import { buildSky, buildClouds, applyTime } from './atmosphere'
import { coachRideInfo } from './coachRide'

const LANE = 1.4   // Fahrspur rechts der Mittellinie
const COACH_LANE = 0.35 // Coach fährt links neben dir (näher an der Mittellinie)

// ---------- Hilfen ----------
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------- Virtuelle Fahrt (bleibt beim Umschalten der Ansicht erhalten) ----------
const ride = {
  key: '', dist: 0, v: 0, grade: 0,
  coach: { active: false, dist: 0, v: 0, sync: '', label: '' },
  lastFrameAt: 0, // wann die 3D-Szene zuletzt gezeichnet hat (Coach-Tipps zum Abstand nur bei sichtbarer Welt)
}
export function rideInfo() {
  const c = ride.coach
  return {
    distM: ride.dist, speedKmh: ride.v * 3.6, gradePct: ride.grade,
    // Abstand zum Coach in m: > 0 = du liegst vorn
    coachGapM: c.active ? ride.dist - c.dist : null,
    coachLabel: c.active ? c.label : '',
    worldVisible: performance.now() - ride.lastFrameAt < 1500,
  }
}

// ---------- Kurs ----------
function buildCourse(def: WorldDef) {
  const pts: THREE.Vector3[] = []
  const n = 48
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
    const r = 1 + def.wobble.reduce((acc, [amp, f, ph]) => acc + amp * Math.sin(f * a + ph), 0)
    pts.push(new THREE.Vector3(Math.cos(a) * def.rx * r, 0, Math.sin(a) * def.rz * r))
  }
  let curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal')
  curve.arcLengthDivisions = 6000
  const k = def.loopM / curve.getLength()
  curve = new THREE.CatmullRomCurve3(pts.map(p => p.multiplyScalar(k)), true, 'centripetal')
  curve.arcLengthDivisions = 6000
  curve.updateArcLengths()
  // Polylinie (alle ~8 m) für Abstandsberechnungen (Gelände, Bepflanzung)
  const nSeg = Math.round(def.loopM / 8)
  const poly = new Float32Array(nSeg * 2)
  const box = new THREE.Box2()
  for (let i = 0; i < nSeg; i++) {
    const p = curve.getPointAt(i / nSeg)
    poly[i * 2] = p.x; poly[i * 2 + 1] = p.z
    box.expandByPoint(new THREE.Vector2(p.x, p.z))
  }
  return { curve, poly, box }
}

// Abstand zur Kurslinie (Punkt–Strecke), mit Raster-Vorauswahl für Tempo
function makeDistance(poly: Float32Array) {
  const n = poly.length / 2
  const CELL = 60
  const grid = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    const key = `${Math.floor(poly[i * 2] / CELL)},${Math.floor(poly[i * 2 + 1] / CELL)}`
    const l = grid.get(key); if (l) l.push(i); else grid.set(key, [i])
  }
  const segDist2 = (i: number, x: number, z: number) => {
    const j = (i + 1) % n
    const ax = poly[i * 2], az = poly[i * 2 + 1], bx = poly[j * 2], bz = poly[j * 2 + 1]
    const vx = bx - ax, vz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)))
    const dx = ax + vx * t - x, dz = az + vz * t - z
    return dx * dx + dz * dz
  }
  return (x: number, z: number) => {
    // Nahbereich exakt über das Raster: alles außerhalb des geprüften Quadrats ist mindestens r·CELL entfernt
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL)
    let best = Infinity
    for (let r = 0; r <= 2; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) for (let gz = cz - r; gz <= cz + r; gz++) {
        if (r && Math.abs(gx - cx) < r && Math.abs(gz - cz) < r) continue
        const l = grid.get(`${gx},${gz}`)
        if (l) for (const i of l) { const d = segDist2(i, x, z); if (d < best) best = d; const d0 = segDist2((i + n - 1) % n, x, z); if (d0 < best) best = d0 }
      }
      if (best <= (r * CELL) * (r * CELL)) return Math.sqrt(best)
    }
    // weiter weg (nur Hügel/Bäume): jeder 4. Punkt genügt, Fehler < 1 m
    for (let i = 0; i < n; i += 4) {
      const dx = poly[i * 2] - x, dz = poly[i * 2 + 1] - z
      const d = dx * dx + dz * dz
      if (d < best) best = d
    }
    return Math.sqrt(best)
  }
}

// ---------- Gelände ----------
function buildTerrain(def: WorldDef, dist: (x: number, z: number) => number, cx: number, cz: number, w: number, d: number) {
  const segX = Math.min(420, Math.round(w / 8)), segZ = Math.min(420, Math.round(d / 8))
  const geo = new THREE.PlaneGeometry(w, d, segX, segZ)
  geo.rotateX(-Math.PI / 2)
  geo.translate(cx, 0, cz)
  const pos = geo.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(pos.count * 3)
  const C = def.colors
  const grass = new THREE.Color(C.grass), grassDark = new THREE.Color(C.grassDark)
  const rock = new THREE.Color(C.rock), snow = new THREE.Color(C.snow)
  const c = new THREE.Color()
  const rnd = mulberry32(7)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i)
    const rel = def.height(x, z, dist(x, z))
    const h = def.road(x, z) + rel
    pos.setY(i, h)
    const jitter = rnd() * 0.25
    const snowLine = def.snowLine + Math.sin(x * 0.013) * 8 + Math.cos(z * 0.017) * 6
    if (h > snowLine) c.copy(rock).lerp(snow, Math.min(1, (h - snowLine) / 10 + jitter))
    else if (rel < def.rockLine) c.copy(grass).lerp(grassDark, Math.min(1, rel / def.rockLine * 0.9 + jitter))
    else c.copy(grassDark).lerp(rock, Math.min(1, (rel - def.rockLine) / 12 + jitter * 0.5))
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }))
}

// Asphalt mit Randlinien und gestrichelter Mittellinie; v läuft entlang der Straße (eine Kachel = 12 m)
function roadTexture(maxAniso: number) {
  const cv = document.createElement('canvas')
  cv.width = 256; cv.height = 512
  const g = cv.getContext('2d')!
  g.fillStyle = '#4b4e53'; g.fillRect(0, 0, cv.width, cv.height)
  const rnd = mulberry32(3)
  for (let i = 0; i < 2600; i++) {
    const v = 60 + rnd() * 40
    g.fillStyle = `rgba(${v},${v},${v + 4},0.35)`
    g.fillRect(rnd() * cv.width, rnd() * cv.height, 2, 2)
  }
  g.fillStyle = '#e9e6dc'
  g.fillRect(14, 0, 9, cv.height)
  g.fillRect(cv.width - 23, 0, 9, cv.height)
  g.fillRect(cv.width / 2 - 4, 0, 8, cv.height * 0.45)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = maxAniso
  return tex
}

// Band entlang der Kurslinie (Straße, Bankett); y folgt der Straßenhöhe am jeweiligen Rand
function ribbon(curve: THREE.CatmullRomCurve3, def: WorldDef, half: number, lift: number, mat: THREE.Material) {
  const L = def.loopM
  const n = Math.round(L / 4)
  const pos = new Float32Array((n + 1) * 2 * 3)
  const uv = new Float32Array((n + 1) * 2 * 2)
  const p = new THREE.Vector3(), t = new THREE.Vector3()
  for (let i = 0; i <= n; i++) {
    const u = (i % n) / n
    curve.getPointAt(u, p)
    curve.getTangentAt(u, t).setY(0).normalize()
    const rx = -t.z, rz = t.x // rechts
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? -1 : 1
      const x = p.x + rx * side * half, z = p.z + rz * side * half
      pos.set([x, def.road(x, z) + lift, z], (i * 2 + k) * 3)
      uv.set([k, (i / n) * L / 12], (i * 2 + k) * 2)
    }
  }
  const idx: number[] = []
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3
    idx.push(a, b, c, b, d, c) // gegen den Uhrzeigersinn von oben → Normale nach oben
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return new THREE.Mesh(geo, mat)
}

// ---------- Instanzen aus einem glTF-Objekt ----------
// Jedes Teil-Mesh (Stamm, Krone …) wird zu einem InstancedMesh – wenige Draw-Calls für Hunderte Bäume.
// Die Instanzen werden in Kacheln (400 m) aufgeteilt, damit nicht sichtbare Kacheln gar nicht gezeichnet werden.
function instanced(root: THREE.Object3D, all: THREE.Matrix4[]): THREE.Object3D {
  const group = new THREE.Group()
  if (!all.length) return group
  const tiles = new Map<string, THREE.Matrix4[]>()
  const v = new THREE.Vector3()
  for (const m of all) {
    v.setFromMatrixPosition(m)
    const key = `${Math.floor(v.x / 400)},${Math.floor(v.z / 400)}`
    const l = tiles.get(key); if (l) l.push(m); else tiles.set(key, [m])
  }
  root.position.set(0, 0, 0); root.rotation.set(0, 0, 0); root.scale.set(1, 1, 1)
  root.updateMatrixWorld(true)
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    const g = m.geometry.clone()
    g.applyMatrix4(m.matrixWorld)
    for (const matrices of tiles.values()) {
      const im = new THREE.InstancedMesh(g, m.material, matrices.length)
      matrices.forEach((mx, i) => im.setMatrixAt(i, mx))
      im.instanceMatrix.needsUpdate = true
      im.computeBoundingSphere()
      group.add(im)
    }
  })
  return group
}

function textSprite(text: string, w = 9) {
  const cv = document.createElement('canvas')
  cv.width = 256; cv.height = 112
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, fog: true })
  const sp = new THREE.Sprite(mat)
  sp.scale.set(w, w * 112 / 256, 1)
  const draw = (t: string) => {
    const g = cv.getContext('2d')!
    g.clearRect(0, 0, cv.width, cv.height)
    g.fillStyle = '#f5f1e6'; g.strokeStyle = '#1d3b4f'; g.lineWidth = 8
    g.beginPath(); g.roundRect(6, 6, cv.width - 12, cv.height - 12, 14); g.fill(); g.stroke()
    g.fillStyle = '#1d3b4f'; g.font = 'bold 58px Segoe UI, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(t, cv.width / 2, cv.height / 2 + 3)
    tex.needsUpdate = true
  }
  draw(text)
  return { sprite: sp, draw }
}

// Start/Ziel-Bogen über der Straße
function buildArch(width: number) {
  const g = new THREE.Group()
  const postMat = new THREE.MeshLambertMaterial({ color: '#d9dde3' })
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.35, 5, 0.35), postMat)
    post.position.set(sx * width / 2, 2.5, 0)
    g.add(post)
  }
  const cv = document.createElement('canvas')
  cv.width = 1024; cv.height = 128
  const c = cv.getContext('2d')!
  const grad = c.createLinearGradient(0, 0, cv.width, 0)
  grad.addColorStop(0, '#2a8f63'); grad.addColorStop(1, '#3ecf8e')
  c.fillStyle = grad; c.fillRect(0, 0, cv.width, cv.height)
  c.fillStyle = '#ffffff'; c.font = 'bold 76px Segoe UI, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'
  c.fillText('START · ZIEL', cv.width / 2, cv.height / 2 + 4)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(width + 0.4, (width + 0.4) * 128 / 1024), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: true }))
  banner.position.y = 4.6
  g.add(banner)
  return g
}

// ---------- Welt ----------
export interface WorldOptions { world: WorldId; time: TimeId; quality: QualityId }
export interface WorldHandle { setTime(t: TimeId): void; dispose(): void }

export function createWorld(container: HTMLElement, opts: WorldOptions): WorldHandle {
  const def = WORLDS[opts.world]
  const Q = QUALITY[opts.quality]
  const L = def.loopM, W = def.roadHalf
  const renderer = new THREE.WebGLRenderer({ antialias: Q.antialias, powerPreference: 'high-performance' })
  let pixelRatio = Math.min(window.devicePixelRatio, Q.maxPixelRatio)
  renderer.setPixelRatio(pixelRatio)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.appendChild(renderer.domElement)
  renderer.domElement.style.display = 'block'

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog('#cfe3ee', 160, 900)
  const camera = new THREE.PerspectiveCamera(55, 1, 0.3, 2600)

  const hemi = new THREE.HemisphereLight('#dceeff', '#4a5a3a', 1.6)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight('#fff4dc', 2.2)
  scene.add(sun)
  const sky = buildSky()
  scene.add(sky.mesh)
  const clouds = Q.clouds ? buildClouds() : null
  if (clouds) scene.add(clouds.group)

  const { curve, poly, box } = buildCourse(def)
  const distToCourse = makeDistance(poly)
  const heightAt = (x: number, z: number, d = distToCourse(x, z)) => def.road(x, z) + def.height(x, z, d)
  const margin = Math.max(700, 900 * def.fogScale)
  const size = box.getSize(new THREE.Vector2()), center = box.getCenter(new THREE.Vector2())
  scene.add(buildTerrain(def, distToCourse, center.x, center.y, size.x + 2 * margin, size.y + 2 * margin))

  // Straße und Bankett (Polygon-Offset statt Höhenabstand: kein Flimmern, kein sichtbarer Absatz)
  const roadMat = new THREE.MeshLambertMaterial({ map: roadTexture(renderer.capabilities.getMaxAnisotropy()), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  const vergeMat = new THREE.MeshLambertMaterial({ color: def.colors.verge, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  scene.add(ribbon(curve, def, W + 1.3, 0.03, vergeMat))
  scene.add(ribbon(curve, def, W, 0.06, roadMat))

  let timeId = opts.time
  let timeDef = resolveTime(timeId)
  const setTimeDef = () => applyTime({ td: timeDef, fogScale: def.fogScale, scene, hemi, sun, sky: sky.mat, clouds: clouds?.mat ?? null })
  setTimeDef()

  const frameAt = (s: number) => {
    const u = (((s % L) + L) % L) / L
    const p = curve.getPointAt(u, new THREE.Vector3())
    const t = curve.getTangentAt(u, new THREE.Vector3()).setY(0).normalize()
    const r = new THREE.Vector3(-t.z, 0, t.x) // rechts
    return { p, t, r }
  }
  const roadY = (x: number, z: number) => def.road(x, z) + 0.06
  // Steigung in % an der Stelle s (Höhendifferenz über ±4 m)
  const gradeAt = (s: number) => {
    const a = frameAt(s - 4).p, b = frameAt(s + 4).p
    return (def.road(b.x, b.z) - def.road(a.x, a.z)) / 8 * 100
  }

  // Start/Ziel-Bogen
  {
    const { p, t } = frameAt(0)
    const arch = buildArch(W * 2 + 2.2)
    arch.position.set(p.x, def.road(p.x, p.z), p.z)
    arch.lookAt(p.x - t.x, arch.position.y, p.z - t.z) // Banner zeigt zum heranfahrenden Rad
    scene.add(arch)
  }

  // Kilometertafeln rechts am Rand – zeigen die nächste Gesamtstrecke (mehrere Runden)
  const postMat = new THREE.MeshLambertMaterial({ color: '#6b5133' })
  const markers = Array.from({ length: L / 1000 }, (_, i) => i * 1000).filter(s => s > 0).map(s => {
    const { p, r } = frameAt(s)
    const base = p.clone().addScaledVector(r, W + 2.4)
    const y = def.road(base.x, base.z)
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 3.2, 6), postMat)
    post.position.set(base.x, y + 1.2, base.z)
    scene.add(post)
    const ts = textSprite(`${s / 1000} km`, 5)
    ts.sprite.position.set(base.x, y + 3.6, base.z)
    scene.add(ts.sprite)
    return { s, ts, shown: -1 }
  })

  // ---------- Modelle laden ----------
  const bike = new BikeRig()
  scene.add(bike.group)
  // Coach: eigenes Rad in Orange/Grau, darüber ein Namensschild
  const coachBike = new BikeRig({ frame: '#2f3a48', jersey: '#f2903a', shorts: '#1d232b', skin: '#d9a27c', helmet: '#f2903a' })
  coachBike.group.visible = false
  scene.add(coachBike.group)
  const coachTag = textSprite('Coach', 1.6)
  coachTag.sprite.visible = false
  scene.add(coachTag.sprite)
  let coachCrank = 1.3, coachWheel = 0, coachEffort = 0
  const coachHead = new THREE.Vector3()
  const bubbleHost = container.parentElement
  const bin = Uint8Array.from(atob(sceneryUrl.split(',')[1]), ch => ch.charCodeAt(0))
  new GLTFLoader().parse(bin.buffer, '', gltf => {
    if (disposed) return
    const byName = (n: string) => gltf.scene.children.find(o => o.name === n)
    const rnd = mulberry32(42)
    const trees: Record<string, THREE.Matrix4[]> = { PineTree: [], LeafTree: [], BirchTree: [] }
    const rocks: THREE.Matrix4[] = []
    const place = (list: THREE.Matrix4[], x: number, y: number, z: number, s: number) =>
      list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2), new THREE.Vector3(s, s * (0.85 + rnd() * 0.3), s)))
    const T = def.trees
    const mix = T.mix
    const pickKind = (rel: number) => {
      const r = rnd()
      if (rel > def.rockLine - 10) return r < 0.85 ? 'PineTree' : 'BirchTree'
      return r < mix.PineTree ? 'PineTree' : r < mix.PineTree + mix.LeafTree ? 'LeafTree' : 'BirchTree'
    }
    // Bäume entlang der Straße: nah dicht, weiter weg lichter
    const tries = Math.round(L * T.perM * Q.treeFactor)
    for (let i = 0; i < tries; i++) {
      const { p, r } = frameAt(rnd() * L)
      const side = rnd() < 0.5 ? -1 : 1
      const off = W + 6 + Math.pow(rnd(), 1.6) * T.maxDist
      const x = p.x + r.x * side * off, z = p.z + r.z * side * off
      const d = distToCourse(x, z)
      if (d < W + 5) continue
      if (rnd() > (d < W + 60 ? 1 : d < W + 200 ? 0.6 : 0.35)) continue
      const rel = def.height(x, z, d), h = def.road(x, z) + rel
      if (rel > T.maxHeight || rel > def.rockLine + 4 || h > def.snowLine - 15) continue
      place(trees[pickKind(rel)], x, h - 0.3, z, 0.75 + rnd() * 0.65)
    }
    // Steine: am Rand und verstreut
    for (let i = 0; i < def.rocks; i++) {
      const { p, r } = frameAt(rnd() * L)
      const side = rnd() < 0.5 ? -1 : 1
      const near = i < def.rocks * 0.4
      const off = near ? W + 3 + rnd() * 10 : W + 20 + rnd() * 300
      const x = p.x + r.x * side * off, z = p.z + r.z * side * off
      if (distToCourse(x, z) < W + 2.5) continue
      place(rocks, x, heightAt(x, z) - 0.2, z, 0.4 + rnd() * (near ? 0.8 : def.id === 'alps' ? 3.5 : 1.6))
    }
    for (const [name, list] of Object.entries(trees)) { const root = byName(name); if (root) scene.add(instanced(root, list)) }
    const rockRoot = byName('Rock'); if (rockRoot) scene.add(instanced(rockRoot, rocks))
  }, err => console.error('scenery.glb', err))
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__ks3d = { scene, bike, THREE, ride }

  // ---------- Animation ----------
  let disposed = false
  let raf = 0
  let lastT = performance.now()
  let time = 0
  let crank = 0, wheelAngle = 0, effort = 0
  const camPos = new THREE.Vector3(), camLook = new THREE.Vector3()
  const want = new THREE.Vector3(), look = new THREE.Vector3()
  let camInit = false

  let lastTimeCheck = 0
  const resize = () => {
    const w = container.clientWidth || 1, h = container.clientHeight || 1
    renderer.setPixelRatio(pixelRatio)
    renderer.setSize(w, h, false)
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  // Automatische Grafik: Bildrate messen und die Auflösung anpassen. Bringt eine Absenkung keine bessere
  // Bildrate (z. B. weil der Bildschirm auf 30 Hz begrenzt ist), wird sie zurückgenommen und die Automatik hält still.
  let fpsT = 0, fpsN = 0, goodFor = 0, frozen = false
  let pending: { fps: number; undo: () => void } | null = null
  const adapt = (dt: number) => {
    if (!Q.adaptive || frozen || dt > 0.25 || document.hidden) return
    fpsT += dt; fpsN++
    if (fpsT < 2) return
    const fps = fpsN / fpsT
    fpsT = 0; fpsN = 0
    if (pending) {
      const p = pending
      pending = null
      if (fps < p.fps * 1.12) { p.undo(); frozen = true; return }
    }
    if (fps < 42) {
      goodFor = 0
      if (pixelRatio > 0.65) {
        const before = pixelRatio
        pixelRatio = Math.max(0.6, pixelRatio - 0.2); resize()
        pending = { fps, undo: () => { pixelRatio = before; resize() } }
      }
    } else if (fps > 57) {
      goodFor += 2
      const max = Math.min(window.devicePixelRatio, Q.maxPixelRatio)
      if (goodFor >= 6 && pixelRatio < max) { pixelRatio = Math.min(max, pixelRatio + 0.1); goodFor = 0; resize() }
    }
  }
  const ro = new ResizeObserver(resize)
  ro.observe(container)
  resize()

  const frame = () => {
    raf = requestAnimationFrame(frame)
    const now = performance.now()
    const dt = Math.min(0.5, (now - lastT) / 1000)
    lastT = now
    time += dt
    sky.mat.uniforms.uTime.value = time
    adapt(dt)
    // Tageszeit „wie draußen“: einmal pro Minute prüfen
    if (timeId === 'auto' && time - lastTimeCheck > 60) { lastTimeCheck = time; const td = resolveTime('auto'); if (td !== timeDef) { timeDef = td; setTimeDef() } }

    const st = getState()
    const p = st.player
    const tel = st.telemetry
    // neue Fahrt → am Start beginnen
    const key = p.startedAt ?? ''
    if (ride.key !== key) { ride.key = key; ride.dist = 0; ride.v = 0 }
    const riding = p.status === 'riding' && !st.dataStale
    const power = riding ? tel.power ?? 0 : 0
    ride.grade = gradeAt(ride.dist)
    const mass = (st.settings?.weightKg || 78) + RIDER.bikeKg
    ride.v = p.status === 'paused' ? 0 : nextSpeed(ride.v, power, ride.grade, mass, dt)
    ride.dist += ride.v * dt

    const cadence = riding ? tel.cadence ?? 0 : 0
    effort += ((cadence > 0 ? 1 : 0) - effort) * Math.min(1, dt * 2)
    crank = (crank + dt * cadence / 60 * Math.PI * 2) % (Math.PI * 2)
    wheelAngle = (wheelAngle + ride.v * dt / BIKE_WHEEL_RADIUS) % (Math.PI * 2)

    const { p: cp, t: bt, r: br } = frameAt(ride.dist)
    const bx = cp.x + br.x * LANE, bz = cp.z + br.z * LANE
    const by = roadY(bx, bz)
    bike.group.position.set(bx, by, bz)
    // Blick in Fahrtrichtung, um die Steigung geneigt
    bike.group.lookAt(bx + bt.x, by + ride.grade / 100, bz + bt.z)
    bike.update(crank, wheelAngle, effort)

    // ---------- Coach als Mitfahrer ----------
    const ci = st.settings ? coachRideInfo(p, st.settings) : null
    const c = ride.coach
    if (ci && ci.resyncKey !== 'none') {
      // neuer Abschnitt (Ziel-Watt) oder neue Fahrt → Coach startet neben dir
      if (!c.active || c.sync !== ci.resyncKey + key) { c.dist = ride.dist; c.v = ride.v; c.sync = ci.resyncKey + key }
      c.active = true
      c.label = ci.label
      const cGrade = gradeAt(c.dist)
      c.v = p.status === 'paused' ? 0 : nextSpeed(c.v, p.status === 'riding' ? ci.power : 0, cGrade, mass, dt)
      c.dist += c.v * dt
      const cCad = p.status === 'riding' && ci.power > 0 ? ci.cadence : 0
      coachEffort += ((cCad > 0 ? 1 : 0) - coachEffort) * Math.min(1, dt * 2)
      coachCrank = (coachCrank + dt * cCad / 60 * Math.PI * 2) % (Math.PI * 2)
      coachWheel = (coachWheel + c.v * dt / BIKE_WHEEL_RADIUS) % (Math.PI * 2)
      const { p: qp, t: qt, r: qr } = frameAt(c.dist)
      const qx = qp.x + qr.x * COACH_LANE, qz = qp.z + qr.z * COACH_LANE
      const qy = roadY(qx, qz)
      coachBike.group.visible = true
      coachBike.group.position.set(qx, qy, qz)
      coachBike.group.lookAt(qx + qt.x, qy + cGrade / 100, qz + qt.z)
      coachBike.update(coachCrank, coachWheel, coachEffort)
      coachTag.sprite.visible = true
      coachTag.sprite.position.set(qx, qy + 2.05, qz)
      // Bildschirmposition des Kopfes für die Sprechblase (CSS-Variablen am .world3d-Element)
      coachHead.set(qx, qy + 2.4, qz).project(camera)
      const onScreen = coachHead.z < 1 && Math.abs(coachHead.x) < 1.1 && Math.abs(coachHead.y) < 1.1
      if (bubbleHost) {
        bubbleHost.dataset.coach = onScreen ? '1' : '0'
        if (onScreen) {
          bubbleHost.style.setProperty('--coach-x', `${((coachHead.x + 1) / 2 * 100).toFixed(1)}%`)
          bubbleHost.style.setProperty('--coach-y', `${((1 - coachHead.y) / 2 * 100).toFixed(1)}%`)
        }
      }
    } else {
      c.active = false
      coachBike.group.visible = false
      coachTag.sprite.visible = false
      if (bubbleHost) bubbleHost.dataset.coach = '0'
    }

    // Kilometertafeln: nächste Gesamtstrecke an dieser Stelle
    for (const m of markers) {
      let total = Math.floor(ride.dist / L) * L + m.s
      if (total < ride.dist - 40) total += L
      if (total !== m.shown) { m.shown = total; m.ts.draw(`${total / 1000} km`) }
    }

    // Verfolgerkamera: hinter und über dem Rad, leicht zur Straßenmitte versetzt
    want.set(bx, 0, bz).addScaledVector(bt, -6.5).addScaledVector(br, -0.7)
    want.y = roadY(want.x, want.z) + 2.5
    look.set(bx, 0, bz).addScaledVector(bt, 8).addScaledVector(br, -0.3)
    look.y = roadY(look.x, look.z) + 1.0
    if (!camInit) { camPos.copy(want); camLook.copy(look); camInit = true }
    const kCam = 1 - Math.exp(-dt * 2.5)
    camPos.lerp(want, kCam)
    camLook.lerp(look, kCam)
    // nie unter das Gelände (Kuppen, Senken)
    camPos.y = Math.max(camPos.y, heightAt(camPos.x, camPos.z) + 0.8)
    camera.position.copy(camPos)
    camera.lookAt(camLook)
    sky.mesh.position.copy(camera.position)
    if (clouds) { clouds.group.position.set(camera.position.x, 0, camera.position.z); clouds.group.rotation.y = time * 0.002 }

    renderer.render(scene, camera)
    ride.lastFrameAt = now
  }
  raf = requestAnimationFrame(frame)

  return {
    setTime(t: TimeId) { timeId = t; timeDef = resolveTime(t); setTimeDef() },
    dispose() {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      scene.traverse(o => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : []
        for (const mt of mats) { (mt as THREE.MeshBasicMaterial).map?.dispose(); mt.dispose() }
      })
      bike.dispose()
      coachBike.dispose()
      if (bubbleHost) bubbleHost.dataset.coach = '0'
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
