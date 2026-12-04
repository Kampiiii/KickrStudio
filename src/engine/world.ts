// 3D-Welt fürs Radtraining: endlose Straße durch wechselnde Landschaft (Wald, Wiesen, Felder, Dörfer, Seen,
// Windparks), Rad mit Fahrer, Coach als Geist-Mitfahrer und Verfolgerkamera. Vorlage ist die Ruderwelt aus
// WaterRowerStudio. Die Szene liest den Zustand selbst (getState) – React rendert dafür nichts neu.
//
// Die Strecke wird je Fahrt aus einem Startwert erzeugt (course.ts) und nach vorn weitergebaut; das Gelände
// entsteht in Kacheln rund um die Kamera, verteilt über mehrere Bilder, damit nichts ruckelt. Was weit hinter
// dir liegt, wird wieder abgebaut.
//
// Tempo und Strecke sind virtuell: Aus der gemessenen Leistung, der Steigung an der aktuellen Stelle und dem
// Gewicht rechnet das Physikmodell aus tour.ts die Geschwindigkeit. Im ERG-Modus ändert die Steigung nur das
// Tempo im Bild, nicht den Widerstand am Trainer.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import sceneryUrl from '../assets/scenery.glb?inline'
import { getState } from '../state'
import { nextSpeed, RIDER } from './tour'
import { BikeRig, BIKE_WHEEL_RADIUS, DEFAULT_BIKE_COLORS } from './bike'
import { WORLDS, QUALITY, resolveTime, smooth, type WorldDef, type WorldId, type TimeId, type QualityId } from './worlds'
import { buildSky, buildClouds, applyTime } from './atmosphere'
import { coachRideInfo } from './coachRide'
import { Course, type Zone, type ZoneType } from './course'
import { hash2, fbm, mulberry32, hashString } from './noise'

const LANE = 1.4        // Fahrspur rechts der Mittellinie
const COACH_LANE = 0.3  // Coach fährt links neben dir
const TILE = 400        // Kachelgröße Gelände (m)
const CHUNK = 200       // Straßenstück (m)
const AHEAD = 6000      // so weit wird die Strecke im Voraus erzeugt

// Bäume je Abschnitt: Faktor nah an der Straße (< 90 m) und weiter weg
const NEAR_TREES: Record<ZoneType, number> = { forest: 1.7, meadow: 0.35, fields: 0.05, village: 0.08, lake: 0.3, windpark: 0.12 }
const FAR_TREES: Record<ZoneType, number> = { forest: 1.5, meadow: 0.7, fields: 0.3, village: 0.5, lake: 0.6, windpark: 0.35 }
const FIELD_COLORS = ['#d8bd55', '#e3d232', '#6e523a', '#7fae45', '#b9c96a', '#c8b27a', '#a7bf4e', '#8a6a48']
const VILLAGES = ['Lindenau', 'Birkenfeld', 'Eichstetten', 'Tannheim', 'Rosenthal', 'Waldhausen', 'Mühlbach', 'Steinach', 'Hohenwart',
  'Bergheim', 'Kirchdorf', 'Sonnwies', 'Erlenbach', 'Buchholz', 'Wiesental', 'Haselgrund', 'Ahornfeld', 'Brunnstadt', 'Moosburg',
  'Kleinweiler', 'Rotbach', 'Fichtenau', 'Talheim', 'Lerchenberg', 'Weidenhof', 'Altmühle', 'Grünau', 'Hirschau']
const WALLS = ['#efe6d2', '#e8d9b8', '#f3efe6', '#d9c2a0', '#dfe3e4', '#e9d4c4']
const ROOFS = ['#9c3b2b', '#7a3326', '#5a5f66', '#8a4a2f', '#6b3a2a']

// ---------- Virtuelle Fahrt (bleibt beim Umschalten der Ansicht erhalten) ----------
const ride = {
  key: '', dist: 0, v: 0, grade: 0,
  coach: { active: false, dist: 0, v: 0, sync: '', label: '' },
  lastFrameAt: 0, // wann die 3D-Szene zuletzt gezeichnet hat (Coach-Tipps zum Abstand nur bei sichtbarer Welt)
  zone: '' as string,
}
export function rideInfo() {
  const c = ride.coach
  return {
    distM: ride.dist, speedKmh: ride.v * 3.6, gradePct: ride.grade,
    // Abstand zum Coach in m: > 0 = du liegst vorn
    coachGapM: c.active ? ride.dist - c.dist : null,
    coachLabel: c.active ? c.label : '',
    worldVisible: performance.now() - ride.lastFrameAt < 1500,
    zone: ride.zone,
  }
}

// ---------- kleine Bausteine ----------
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

function textSprite(text: string, w = 9) {
  const cv = document.createElement('canvas')
  cv.width = 256; cv.height = 112
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, fog: true, transparent: true })
  const sp = new THREE.Sprite(mat)
  sp.scale.set(w, w * 112 / 256, 1)
  const g = cv.getContext('2d')!
  g.fillStyle = '#f5f1e6'; g.strokeStyle = '#1d3b4f'; g.lineWidth = 8
  g.beginPath(); g.roundRect(6, 6, cv.width - 12, cv.height - 12, 14); g.fill(); g.stroke()
  g.fillStyle = '#1d3b4f'; g.textAlign = 'center'; g.textBaseline = 'middle'
  let size = 58
  do { g.font = `bold ${size}px Segoe UI, Arial, sans-serif`; size -= 4 } while (g.measureText(text).width > cv.width - 36 && size > 20)
  g.fillText(text, cv.width / 2, cv.height / 2 + 3)
  return { sprite: sp, dispose: () => { tex.dispose(); mat.dispose() } }
}

// Ortsschild (gelb, schwarzer Rand) auf zwei Pfosten
function townSign(name: string) {
  const cv = document.createElement('canvas')
  cv.width = 512; cv.height = 256
  const g = cv.getContext('2d')!
  g.fillStyle = '#f2c500'; g.fillRect(0, 0, 512, 256)
  g.strokeStyle = '#111'; g.lineWidth = 14; g.strokeRect(14, 14, 484, 228)
  g.fillStyle = '#111'; g.textAlign = 'center'; g.textBaseline = 'middle'
  let size = 92
  do { g.font = `bold ${size}px Arial, sans-serif`; size -= 4 } while (g.measureText(name).width > 440 && size > 30)
  g.fillText(name, 256, 118)
  g.font = '34px Arial, sans-serif'; g.fillText('Landkreis Kickr', 256, 200)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide })
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.8), mat)
  plate.position.y = 2.1
  const group = new THREE.Group()
  group.add(plate)
  const postMat = new THREE.MeshLambertMaterial({ color: '#9aa0a6' })
  for (const sx of [-0.55, 0.55]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.1, 6), postMat)
    post.position.set(sx, 1.05, -0.03)
    group.add(post)
  }
  return group
}

// Start-Bogen über der Straße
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
  c.fillText('START', cv.width / 2, cv.height / 2 + 4)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(width + 0.4, (width + 0.4) * 128 / 1024), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: true }))
  banner.position.y = 4.6
  g.add(banner)
  return g
}

const disposeTree = (root: THREE.Object3D) => root.traverse(o => {
  const m = o as THREE.Mesh
  if (!m.isMesh) return
  m.geometry.dispose()
  const mats = Array.isArray(m.material) ? m.material : [m.material]
  for (const mt of mats) { (mt as THREE.MeshBasicMaterial).map?.dispose(); mt.dispose() }
})

// Teile eines glTF-Objekts mit eingerechneter Lage – Grundlage für InstancedMesh je Kachel
interface Template { parts: { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[] }[] }
function template(root: THREE.Object3D): Template {
  root.position.set(0, 0, 0); root.rotation.set(0, 0, 0); root.scale.set(1, 1, 1)
  root.updateMatrixWorld(true)
  const parts: Template['parts'] = []
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    const geo = m.geometry.clone()
    geo.applyMatrix4(m.matrixWorld)
    parts.push({ geo, mat: m.material })
  })
  return { parts }
}
function instances(t: Template | undefined, list: THREE.Matrix4[], into: THREE.Object3D, out: THREE.InstancedMesh[]) {
  if (!t || !list.length) return
  for (const p of t.parts) {
    const im = new THREE.InstancedMesh(p.geo, p.mat, list.length)
    list.forEach((mx, i) => im.setMatrixAt(i, mx))
    im.instanceMatrix.needsUpdate = true
    im.computeBoundingSphere()
    into.add(im)
    out.push(im)
  }
}

// ---------- Welt ----------
export interface WorldOptions { world: WorldId; time: TimeId; quality: QualityId }
export interface WorldHandle { setTime(t: TimeId): void; dispose(): void }

interface Lake { cx: number; cz: number; rx: number; rz: number; cos: number; sin: number; level: number; reach: number }
interface Plan { zone: Zone; flatD: number; lake: Lake | null; cx: number; cz: number; group: THREE.Group | null; rotors: THREE.Object3D[]; extra: THREE.InstancedMesh[]; disposers: (() => void)[] }
interface Tile { tx: number; tz: number; group: THREE.Group; ims: THREE.InstancedMesh[]; geo: THREE.BufferGeometry | null }

export function createWorld(container: HTMLElement, opts: WorldOptions): WorldHandle {
  const def: WorldDef = WORLDS[opts.world]
  const Q = QUALITY[opts.quality]
  const W = def.roadHalf
  const spacing = Q.treeFactor >= 1 ? 8 : Q.treeFactor >= 0.7 ? 10 : 12.5
  const RADIUS = Math.min(1750, 900 * def.fogScale + 250)   // so weit reicht das Gelände um die Kamera

  const renderer = new THREE.WebGLRenderer({ antialias: Q.antialias, powerPreference: 'high-performance' })
  let pixelRatio = Math.min(window.devicePixelRatio, Q.maxPixelRatio)
  renderer.setPixelRatio(pixelRatio)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.appendChild(renderer.domElement)
  renderer.domElement.style.display = 'block'

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog('#cfe3ee', 160, 900)
  const camera = new THREE.PerspectiveCamera(55, 1, 0.3, 2800)

  const hemi = new THREE.HemisphereLight('#dceeff', '#4a5a3a', 1.6)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight('#fff4dc', 2.2)
  scene.add(sun)
  const sky = buildSky()
  scene.add(sky.mesh)
  const clouds = Q.clouds ? buildClouds() : null
  if (clouds) scene.add(clouds.group)

  let timeId = opts.time
  let timeDef = resolveTime(timeId)
  const setTimeDef = () => applyTime({ td: timeDef, fogScale: def.fogScale, scene, hemi, sun, sky: sky.mat, clouds: clouds?.mat ?? null })
  setTimeDef()

  // gemeinsame Materialien und Grundformen (werden erst beim Schließen freigegeben)
  const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
  const roadMat = new THREE.MeshLambertMaterial({ map: roadTexture(renderer.capabilities.getMaxAnisotropy()), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  const vergeMat = new THREE.MeshLambertMaterial({ color: def.colors.verge, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  const waterMat = new THREE.MeshPhongMaterial({ color: '#4d7f9e', specular: '#cfe3ee', shininess: 90 })
  const postMat = new THREE.MeshLambertMaterial({ color: '#6b5133' })
  const whiteMat = new THREE.MeshLambertMaterial({ color: '#eef1f3' })
  const hayMat = new THREE.MeshLambertMaterial({ color: '#d6bf73' })
  const doorMat = new THREE.MeshLambertMaterial({ color: '#5a3f2c' })
  const windowMat = new THREE.MeshLambertMaterial({ color: '#2d3d4c' })
  const wallMats = WALLS.map(c => new THREE.MeshLambertMaterial({ color: c }))
  const roofMats = ROOFS.map(c => new THREE.MeshLambertMaterial({ color: c }))
  const unitBox = new THREE.BoxGeometry(1, 1, 1)
  // Satteldach: Dreieck (Breite 1 entlang X, Höhe 1) über die Länge 1 entlang Z gezogen
  const unitRoof = (() => {
    const sh = new THREE.Shape([new THREE.Vector2(-0.5, 0), new THREE.Vector2(0.5, 0), new THREE.Vector2(0, 1)])
    return new THREE.ExtrudeGeometry(sh, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5)
  })()
  const unitCircle = new THREE.CircleGeometry(1, 56).rotateX(-Math.PI / 2)
  const unitCone4 = new THREE.ConeGeometry(0.71, 1, 4).rotateY(Math.PI / 4)
  const towerGeo = new THREE.CylinderGeometry(1.1, 2.0, 75, 10)
  const bladeGeo = new THREE.BoxGeometry(1.4, 30, 0.35).translate(0, 15, 0)
  const hubGeo = new THREE.SphereGeometry(1.4, 10, 8)
  const hayGeo = new THREE.CylinderGeometry(0.75, 0.75, 1.2, 12).rotateZ(Math.PI / 2)
  const kmPostGeo = new THREE.CylinderGeometry(0.1, 0.1, 3.2, 6)
  const sharedGeos = [unitBox, unitRoof, unitCircle, unitCone4, towerGeo, bladeGeo, hubGeo, hayGeo, kmPostGeo]
  const sharedMats: THREE.Material[] = [terrainMat, roadMat, vergeMat, waterMat, postMat, whiteMat, hayMat, doorMat, windowMat, ...wallMats, ...roofMats]

  // ---------- Strecke (je Fahrt neu) ----------
  let course!: Course
  let seed = 0
  let ox = 0, oz = 0
  const roadH = (x: number, z: number) => def.road(x + ox, z + oz)
  const plans = new Map<Zone, Plan>()
  let lakes: Lake[] = []
  const tiles = new Map<number, Tile>()
  const chunks = new Map<number, THREE.Mesh[]>()
  const kmSigns = new Map<number, { obj: THREE.Object3D[]; dispose: () => void }>()
  let arch: THREE.Group | null = null

  // Gelände: Hügel/Berge über der Straßenhöhe, in Dörfern und an Seen flacher, Seebecken eingeschnitten
  const lakeQ = (lk: Lake, x: number, z: number) => {
    const dx = x - lk.cx, dz = z - lk.cz
    const lx = dx * lk.cos - dz * lk.sin, lz = dx * lk.sin + dz * lk.cos
    return Math.sqrt((lx / lk.rx) ** 2 + (lz / lk.rz) ** 2)
  }
  const lakeShape = (lk: Lake, x: number, z: number, h: number, d: number) => {
    if (Math.abs(x - lk.cx) > lk.reach || Math.abs(z - lk.cz) > lk.reach) return h
    const q = lakeQ(lk, x, z)
    if (q < 1) return lk.level - 0.4 - 3.5 * (1 - q * q)
    if (q < 1.6 && d > W + 4) { // Uferwall, aber nie auf der Straße
      const raise = lk.level + Math.min(0.6, 0.15 + (q - 1) * 1.5) - h
      if (raise > 0) return h + raise * (1 - smooth(1.2, 1.6, q))
    }
    return h
  }
  const flatOf = (zn: Zone) => plans.get(zn)?.flatD ?? (zn.type === 'village' ? 60 : 0)
  const terrainAt = (x: number, z: number, d: number, s: number) => {
    let rel = def.height(x + ox, z + oz, d)
    rel *= course.blend(s, zn => { const fd = flatOf(zn); return fd ? smooth(fd, fd + 140, d) : 1 })
    let h = roadH(x, z) + rel
    for (const lk of lakes) h = lakeShape(lk, x, z, h, d)
    return h
  }
  const heightAt = (x: number, z: number) => { const n = course.nearest(x, z); return terrainAt(x, z, n.d, n.s) }

  const frameAt = (s: number) => {
    const f = course.frame(s)
    return { p: new THREE.Vector3(f.x, 0, f.z), t: new THREE.Vector3(f.tx, 0, f.tz), r: new THREE.Vector3(f.rx, 0, f.rz) }
  }
  const roadY = (x: number, z: number) => roadH(x, z) + 0.06
  const gradeAt = (s: number) => {
    const a = course.frame(s - 4), b = course.frame(s + 4)
    return (roadH(b.x, b.z) - roadH(a.x, a.z)) / 8 * 100
  }
  const isClear = (x: number, z: number, need: number) => course.nearest(x, z).d >= need && !lakes.some(lk => lakeQ(lk, x, z) < 1.25)

  // ---------- Abschnitte: planen (vor dem Gelände, wegen Seen) und bauen ----------
  const planZone = (zn: Zone): Plan => {
    const rnd = mulberry32(zn.seed)
    const mid = (zn.s0 + zn.s1) / 2
    const f = course.frame(mid)
    const plan: Plan = { zone: zn, flatD: zn.type === 'village' ? 60 : 0, lake: null, cx: f.x, cz: f.z, group: null, rotors: [], extra: [], disposers: [] }
    if (zn.type !== 'lake') return plan
    let rx = 70 + rnd() * 70, rz = 45 + rnd() * 35
    const rot = rnd() * Math.PI
    const firstSide = rnd() < 0.5 ? 1 : -1
    for (let attempt = 0; attempt < 4 && !plan.lake; attempt++) {
      const side = attempt % 2 ? -firstSide : firstSide
      const R = Math.max(rx, rz)
      // Ufer etwa 18 m neben der Straße, damit man den See beim Vorbeifahren sieht
      const off = W + R + 18
      const cx = f.x + f.rx * side * off, cz = f.z + f.rz * side * off
      if (course.nearest(cx, cz).d >= W + R + 12 && !lakes.some(l => Math.hypot(l.cx - cx, l.cz - cz) < l.reach + R * 1.7)) {
        const cos = Math.cos(rot), sin = Math.sin(rot)
        // Wasserspiegel knapp unter der Straße; höchstens 2 m über der niedrigsten Stelle am Ufer (kein hoher Damm)
        let minH = Infinity
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2
          const lx = Math.cos(a) * rx * 1.2, lz = Math.sin(a) * rz * 1.2
          minH = Math.min(minH, roadH(cx + lx * cos + lz * sin, cz - lx * sin + lz * cos))
        }
        const level = Math.min(roadH(f.x, f.z) - 0.6, minH + 2)
        plan.lake = { cx, cz, rx, rz, cos, sin, level, reach: R * 1.7 }
        plan.flatD = off + 1.6 * R + 30
        plan.cx = cx; plan.cz = cz
      }
      if (attempt === 1) { rx *= 0.7; rz *= 0.7 }
    }
    if (plan.lake) lakes.push(plan.lake)
    return plan
  }

  const buildVillage = (plan: Plan, g: THREE.Group, rnd: () => number) => {
    const zn = plan.zone
    const mid = (zn.s0 + zn.s1) / 2
    const churchSide = rnd() < 0.5 ? 1 : -1
    // Häuser beidseits der Straße, Vorderseite zur Straße
    for (let s = zn.s0 + 110; s < zn.s1 - 110; s += 24 + rnd() * 18) {
      for (const side of [1, -1]) {
        if (Math.abs(s - mid) < 40 && side === churchSide) continue
        if (rnd() > 0.78) continue
        const rows = rnd() < 0.35 ? 2 : 1
        for (let row = 0; row < rows; row++) {
          const f = course.frame(s + (rnd() - 0.5) * 6)
          const w = 7 + rnd() * 4, l = 8 + rnd() * 4, hh = 4.2 + rnd() * 2.8
          const d = W + 9 + rnd() * 7 + row * (l + 10)
          const px = f.x + f.rx * side * d, pz = f.z + f.rz * side * d
          if (!isClear(px, pz, W + 3 + Math.max(w, l) * 0.75)) continue
          const house = new THREE.Group()
          house.position.set(px, heightAt(px, pz), pz)
          house.rotation.y = Math.atan2(-f.rx * side, -f.rz * side) // +Z zeigt zur Straße
          const walls = new THREE.Mesh(unitBox, wallMats[Math.floor(rnd() * wallMats.length)])
          walls.scale.set(w, hh + 2, l); walls.position.y = hh / 2 - 1
          const roof = new THREE.Mesh(unitRoof, roofMats[Math.floor(rnd() * roofMats.length)])
          roof.scale.set(w + 0.9, 2.6 + rnd() * 1.8, l + 1.2); roof.position.y = hh
          const door = new THREE.Mesh(unitBox, doorMat)
          door.scale.set(1.1, 2.1, 0.12); door.position.set((rnd() - 0.5) * w * 0.4, 1.05, l / 2 + 0.03)
          house.add(walls, roof, door)
          for (const wx of [-w * 0.3, w * 0.3]) {
            const win = new THREE.Mesh(unitBox, windowMat)
            win.scale.set(1.1, 1.1, 0.1); win.position.set(wx, hh - 1.4, l / 2 + 0.03)
            house.add(win)
          }
          g.add(house)
        }
      }
    }
    // Kirche
    const f = course.frame(mid)
    const d = W + 20
    const px = f.x + f.rx * churchSide * d, pz = f.z + f.rz * churchSide * d
    if (isClear(px, pz, W + 10)) {
      const ch = new THREE.Group()
      ch.position.set(px, heightAt(px, pz), pz)
      ch.rotation.y = Math.atan2(f.tx, f.tz) // Längsseite entlang der Straße
      const nave = new THREE.Mesh(unitBox, wallMats[2]); nave.scale.set(9, 10, 20); nave.position.y = 4
      const roof = new THREE.Mesh(unitRoof, roofMats[0]); roof.scale.set(10, 5, 20.6); roof.position.y = 9
      const tower = new THREE.Mesh(unitBox, wallMats[2]); tower.scale.set(4.6, 24, 4.6); tower.position.set(0, 11, 12)
      const spire = new THREE.Mesh(unitCone4, roofMats[2]); spire.scale.set(6.4, 9, 6.4); spire.position.set(0, 27.5, 12)
      ch.add(nave, roof, tower, spire)
      g.add(ch)
    }
    // Ortsschild am Ortseingang (rechts, zum heranfahrenden Rad gedreht)
    const name = VILLAGES[Math.floor(rnd() * VILLAGES.length)]
    const fs = course.frame(zn.s0 + 70)
    const sign = townSign(name)
    const sx = fs.x + fs.rx * (W + 1.6), sz = fs.z + fs.rz * (W + 1.6)
    sign.position.set(sx, roadH(sx, sz), sz)
    sign.rotation.y = Math.atan2(-fs.tx, -fs.tz)
    g.add(sign)
    plan.disposers.push(() => disposeTree(sign))
  }

  const buildLake = (plan: Plan, g: THREE.Group, rnd: () => number, tmpl: Record<string, Template>) => {
    const lk = plan.lake!
    const water = new THREE.Mesh(unitCircle, waterMat)
    water.scale.set(lk.rx * 1.18, 1, lk.rz * 1.18)
    water.rotation.y = Math.atan2(lk.sin, lk.cos)
    water.position.set(lk.cx, lk.level, lk.cz)
    g.add(water)
    const toWorld = (lx: number, lz: number): [number, number] => [lk.cx + lx * lk.cos + lz * lk.sin, lk.cz - lx * lk.sin + lz * lk.cos]
    // Schilf am Ufer
    const reeds: THREE.Matrix4[] = []
    for (let k = 0; k < 70; k++) {
      const a = rnd() * Math.PI * 2, q = 0.93 + rnd() * 0.12
      const [x, z] = toWorld(Math.cos(a) * lk.rx * q, Math.sin(a) * lk.rz * q)
      reeds.push(new THREE.Matrix4().compose(new THREE.Vector3(x, lk.level + 0.4, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.3), new THREE.Vector3(1.2, 1 + rnd() * 0.5, 1.2)))
    }
    instances(tmpl.Reeds, reeds, g, plan.extra)
    // Bootshaus mit Steg an der Uferseite zur Straße
    const bh = tmpl.Boathouse
    if (bh) {
      const n = course.nearest(lk.cx, lk.cz), f = course.frame(n.s)
      const dx = f.x - lk.cx, dz = f.z - lk.cz
      const lx = dx * lk.cos - dz * lk.sin, lz = dx * lk.sin + dz * lk.cos
      const a = Math.atan2(lz / lk.rz, lx / lk.rx) + (rnd() - 0.5) * 0.8
      const [x, z] = toWorld(Math.cos(a) * lk.rx * 1.12, Math.sin(a) * lk.rz * 1.12)
      const obj = new THREE.Group()
      for (const p of bh.parts) obj.add(new THREE.Mesh(p.geo, p.mat))
      obj.position.set(x, Math.max(lk.level + 0.4, heightAt(x, z)), z)
      obj.lookAt(lk.cx, obj.position.y, lk.cz)
      g.add(obj)
    }
  }

  const buildWindpark = (plan: Plan, g: THREE.Group, rnd: () => number) => {
    const zn = plan.zone
    const count = 5 + Math.floor(rnd() * 4)
    const yaw = (seed % 628) / 100 // alle Rotoren im selben Wind
    const mainSide = rnd() < 0.5 ? 1 : -1 // Windpark überwiegend auf einer Seite
    for (let k = 0; k < count; k++) {
      const s = zn.s0 + 150 + ((k + 0.5) / count) * (zn.s1 - zn.s0 - 300) + (rnd() - 0.5) * 60
      const f = course.frame(s), side = rnd() < 0.75 ? mainSide : -mainSide
      const d = 80 + rnd() * 220
      const px = f.x + f.rx * side * d, pz = f.z + f.rz * side * d
      if (!isClear(px, pz, 70)) continue
      const t = new THREE.Group()
      t.position.set(px, heightAt(px, pz) - 1, pz)
      const tower = new THREE.Mesh(towerGeo, whiteMat); tower.position.y = 37.5
      const head = new THREE.Group(); head.position.y = 76; head.rotation.y = yaw
      const nacelle = new THREE.Mesh(unitBox, whiteMat); nacelle.scale.set(3, 3, 8); nacelle.position.z = 0.5
      const rotor = new THREE.Group(); rotor.position.z = 5
      rotor.add(new THREE.Mesh(hubGeo, whiteMat))
      for (let b = 0; b < 3; b++) { const bl = new THREE.Mesh(bladeGeo, whiteMat); bl.rotation.z = b * Math.PI * 2 / 3; rotor.add(bl) }
      rotor.rotation.z = rnd() * 6.3
      head.add(nacelle, rotor)
      t.add(tower, head)
      g.add(t)
      plan.rotors.push(rotor)
    }
  }

  const buildBales = (plan: Plan, g: THREE.Group, rnd: () => number) => {
    const zn = plan.zone
    const bales: THREE.Matrix4[] = []
    const groups = 2 + Math.floor(rnd() * 3)
    for (let k = 0; k < groups; k++) {
      const f = course.frame(zn.s0 + rnd() * (zn.s1 - zn.s0)), side = rnd() < 0.5 ? 1 : -1
      const d0 = 30 + rnd() * 90
      const n = 3 + Math.floor(rnd() * 6)
      for (let b = 0; b < n; b++) {
        const d = d0 + (rnd() - 0.5) * 30, along = (rnd() - 0.5) * 40
        const px = f.x + f.rx * side * d + f.tx * along, pz = f.z + f.rz * side * d + f.tz * along
        if (!isClear(px, pz, W + 8)) continue
        bales.push(new THREE.Matrix4().compose(new THREE.Vector3(px, heightAt(px, pz) + 0.65, pz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.3), new THREE.Vector3(1, 1, 1)))
      }
    }
    if (!bales.length) return
    const im = new THREE.InstancedMesh(hayGeo, hayMat, bales.length)
    bales.forEach((m, i) => im.setMatrixAt(i, m))
    im.computeBoundingSphere()
    g.add(im); plan.extra.push(im)
  }

  const buildPlan = (plan: Plan, tmpl: Record<string, Template>) => {
    const zn = plan.zone
    const rnd = mulberry32(zn.seed ^ 0x9e3779b9)
    const g = new THREE.Group()
    plan.group = g
    if (zn.type === 'village') buildVillage(plan, g, rnd)
    else if (zn.type === 'lake' && plan.lake) buildLake(plan, g, rnd, tmpl)
    else if (zn.type === 'windpark') buildWindpark(plan, g, rnd)
    if (zn.type === 'meadow' || zn.type === 'fields' || zn.type === 'windpark') buildBales(plan, g, rnd)
    scene.add(g)
  }

  const dropPlan = (plan: Plan) => {
    if (plan.group) { scene.remove(plan.group); plan.group = null }
    for (const im of plan.extra) im.dispose()
    plan.extra = []
    plan.disposers.forEach(f => f()); plan.disposers = []
    plan.rotors = []
  }

  // ---------- Geländekacheln ----------
  const C = def.colors
  const grass = new THREE.Color(C.grass), grassDark = new THREE.Color(C.grassDark), rock = new THREE.Color(C.rock), snow = new THREE.Color(C.snow)
  const sand = new THREE.Color('#b8ad83')
  const fieldCols = FIELD_COLORS.map(c => new THREE.Color(c))
  const col = new THREE.Color()

  const colorAt = (x: number, z: number, h: number, rel: number, d: number, s: number) => {
    const jitter = hash2(Math.floor(x / 3), Math.floor(z / 3), 7) * 0.25
    const snowLine = def.snowLine + Math.sin(x * 0.013) * 8 + Math.cos(z * 0.017) * 6
    if (h > snowLine) col.copy(rock).lerp(snow, Math.min(1, (h - snowLine) / 10 + jitter))
    else if (rel < def.rockLine) col.copy(grass).lerp(grassDark, Math.min(1, Math.max(0, rel) / def.rockLine * 0.9 + jitter))
    else col.copy(grassDark).lerp(rock, Math.min(1, (rel - def.rockLine) / 12 + jitter * 0.5))
    // Felder: Parzellen in verschiedenen Farben
    if (d > W + 4 && d < 520 && rel < 16) {
      const fw = course.blend(s, zn => (zn.type === 'fields' ? 1 : zn.type === 'windpark' || zn.type === 'village' ? 0.5 : 0), 120) * (1 - smooth(380, 520, d))
      if (fw > 0.01) {
        const a = (seed % 1000) / 1000 * Math.PI, ca = Math.cos(a), sa = Math.sin(a)
        const u = x * ca + z * sa, v = -x * sa + z * ca
        const pick = hash2(Math.floor(u / 45), Math.floor(v / 110), seed)
        if (pick < 0.88) col.lerp(fieldCols[Math.floor(pick / 0.88 * fieldCols.length)], Math.min(1, fw * 1.1))
      }
    }
    for (const lk of lakes) {
      if (Math.abs(x - lk.cx) > lk.reach || Math.abs(z - lk.cz) > lk.reach) continue
      const q = lakeQ(lk, x, z)
      if (q < 1.25) col.lerp(sand, q < 1 ? 0.9 : (1.25 - q) * 3.6)
    }
    return col
  }

  function* buildTile(tile: Tile): Generator<void, void, void> {
    const x0 = tile.tx * TILE, z0 = tile.tz * TILE
    const N = Math.round(TILE / spacing), step = TILE / N
    const pos = new Float32Array((N + 1) * (N + 1) * 3)
    const cols = new Float32Array((N + 1) * (N + 1) * 3)
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const x = x0 + i * step, z = z0 + j * step
        const n = course.nearest(x, z)
        const h = terrainAt(x, z, n.d, n.s)
        const k = (j * (N + 1) + i) * 3
        pos[k] = x; pos[k + 1] = h; pos[k + 2] = z
        const c = colorAt(x, z, h, h - roadH(x, z), n.d, n.s)
        cols[k] = c.r; cols[k + 1] = c.g; cols[k + 2] = c.b
      }
      if (j % 6 === 5) yield
    }
    const idx = new Uint32Array(N * N * 6)
    let q = 0
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeBoundingSphere()
    tile.geo = geo
    tile.group.add(new THREE.Mesh(geo, terrainMat))
    yield

    // Bäume und Steine
    const tmpl = templates
    if (!tmpl) return
    const rnd = mulberry32(Math.floor(hash2(tile.tx, tile.tz, seed) * 4294967296))
    const T = def.trees
    const maxD = Math.max(T.near * 1.7, T.far * 1.5)
    const cand = Math.round(TILE * TILE * maxD * Q.treeFactor)
    const lists: Record<string, THREE.Matrix4[]> = { PineTree: [], LeafTree: [], BirchTree: [], Rock: [] }
    const up = new THREE.Vector3(0, 1, 0)
    const place = (list: THREE.Matrix4[], x: number, y: number, z: number, s: number) =>
      list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, rnd() * Math.PI * 2), new THREE.Vector3(s, s * (0.85 + rnd() * 0.3), s)))
    for (let k = 0; k < cand; k++) {
      const x = x0 + rnd() * TILE, z = z0 + rnd() * TILE
      const pick = rnd()
      const n = course.nearest(x, z)
      if (n.d < W + 5) continue
      let p: number
      if (n.d < 90) p = T.near * course.blend(n.s, zn => NEAR_TREES[zn.type])
      else p = T.far * course.blend(n.s, zn => FAR_TREES[zn.type]) * smooth(T.patch - 0.07, T.patch + 0.07, fbm((x + ox) / 380, (z + oz) / 380, 77))
      if (pick * maxD > p) continue
      if (lakes.some(lk => lakeQ(lk, x, z) < 1.3)) continue
      const h = terrainAt(x, z, n.d, n.s), rel = h - roadH(x, z)
      if (rel > T.maxHeight || rel > def.rockLine + 4 || h > def.snowLine - 15) continue
      const r = rnd(), mix = T.mix
      const kind = rel > def.rockLine - 10 ? (r < 0.85 ? 'PineTree' : 'BirchTree')
        : r < mix.PineTree ? 'PineTree' : r < mix.PineTree + mix.LeafTree ? 'LeafTree' : 'BirchTree'
      place(lists[kind], x, h - 0.3, z, 0.75 + rnd() * 0.65)
      if (k % 150 === 149) yield
    }
    const rocks = Math.round(TILE * TILE * (def.id === 'alps' ? 0.0005 : 0.00025))
    for (let k = 0; k < rocks; k++) {
      const x = x0 + rnd() * TILE, z = z0 + rnd() * TILE
      const n = course.nearest(x, z)
      if (n.d < W + 2.5 || lakes.some(lk => lakeQ(lk, x, z) < 1.1)) continue
      const zt = course.zoneAt(n.s).type
      if ((zt === 'village' || zt === 'fields') && n.d < 120) continue
      place(lists.Rock, x, terrainAt(x, z, n.d, n.s) - 0.2, z, 0.4 + rnd() * (n.d < 40 ? 0.8 : def.id === 'alps' ? 3.5 : 1.6))
    }
    for (const [name, list] of Object.entries(lists)) instances(tmpl[name], list, tile.group, tile.ims)
  }

  const dropTile = (t: Tile) => {
    scene.remove(t.group)
    t.geo?.dispose()
    for (const im of t.ims) im.dispose()
  }

  // ---------- Straßenstücke ----------
  const ribbon = (k: number, half: number, lift: number, mat: THREE.Material) => {
    const n = CHUNK / 4
    const pos = new Float32Array((n + 1) * 6), uv = new Float32Array((n + 1) * 4)
    for (let i = 0; i <= n; i++) {
      const s = k * CHUNK + i * 4
      const f = course.frame(s)
      for (let e = 0; e < 2; e++) {
        const side = e === 0 ? -1 : 1
        const x = f.x + f.rx * side * half, z = f.z + f.rz * side * half
        pos.set([x, roadH(x, z) + lift, z], (i * 2 + e) * 3)
        uv.set([e, s / 12], (i * 2 + e) * 2)
      }
    }
    const idx: number[] = []
    for (let i = 0; i < n; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, b, c, b, d, c) }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(idx)
    geo.computeVertexNormals()
    const m = new THREE.Mesh(geo, mat)
    scene.add(m)
    return m
  }

  // ---------- Modelle laden ----------
  let templates: Record<string, Template> | null = null
  let job: Generator<void, void, void> | null = null
  let jobTile: Tile | null = null
  let firstFill = true
  const bin = Uint8Array.from(atob(sceneryUrl.split(',')[1]), ch => ch.charCodeAt(0))
  new GLTFLoader().parse(bin.buffer, '', gltf => {
    if (disposed) return
    const t: Record<string, Template> = {}
    for (const name of ['PineTree', 'LeafTree', 'BirchTree', 'Rock', 'Reeds', 'Boathouse']) {
      const root = gltf.scene.children.find(o => o.name === name)
      if (root) t[name] = template(root)
    }
    templates = t
    // bereits gebaute Kacheln (ohne Bäume) neu aufbauen
    for (const tl of tiles.values()) dropTile(tl)
    tiles.clear()
    job = null; jobTile = null
    firstFill = true
  }, err => console.error('scenery.glb', err))

  // ---------- Fahrt wechseln: alles Streckenabhängige neu ----------
  const resetCourse = (key: string) => {
    for (const t of tiles.values()) dropTile(t)
    tiles.clear()
    for (const ms of chunks.values()) for (const m of ms) { scene.remove(m); m.geometry.dispose() }
    chunks.clear()
    for (const p of plans.values()) dropPlan(p)
    plans.clear()
    lakes = []
    for (const k of kmSigns.values()) { k.obj.forEach(o => scene.remove(o)); k.dispose() }
    kmSigns.clear()
    if (arch) { scene.remove(arch); disposeTree(arch); arch = null }
    job = null; jobTile = null
    seed = hashString(`${opts.world}|${key || 'vorschau'}`)
    const r = mulberry32(seed)
    ox = (r() - 0.5) * 40000; oz = (r() - 0.5) * 40000
    course = new Course(seed, def.course, def.zones)
    course.ensure(Math.max(AHEAD, ride.dist + AHEAD))
    const f = course.frame(0)
    arch = buildArch(W * 2 + 2.2)
    arch.position.set(f.x, roadH(f.x, f.z), f.z)
    arch.lookAt(f.x - f.tx, arch.position.y, f.z - f.tz)
    scene.add(arch)
    firstFill = true
  }

  // Fahrer und Coach (Geist: halbdurchsichtig, leuchtend – wie beim Rudern)
  const bike = new BikeRig()
  scene.add(bike.group)
  const ghostMat = new THREE.MeshLambertMaterial({ color: '#c8f0ff', emissive: '#4aa8dc', transparent: true, opacity: 0.5, depthWrite: false })
  const coachBike = new BikeRig(DEFAULT_BIKE_COLORS, ghostMat)
  coachBike.group.visible = false
  coachBike.group.traverse(o => { o.renderOrder = 2 })
  scene.add(coachBike.group)
  const tagCv = document.createElement('canvas')
  tagCv.width = 128; tagCv.height = 64
  {
    const g = tagCv.getContext('2d')!
    g.fillStyle = 'rgba(30,110,160,0.85)'; g.beginPath(); g.roundRect(4, 4, 120, 40, 12); g.fill()
    g.beginPath(); g.moveTo(52, 44); g.lineTo(64, 60); g.lineTo(76, 44); g.fill()
    g.fillStyle = '#fff'; g.font = 'bold 26px Segoe UI, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText('Coach', 64, 25)
  }
  const tagTex = new THREE.CanvasTexture(tagCv); tagTex.colorSpace = THREE.SRGBColorSpace
  const tagMat = new THREE.SpriteMaterial({ map: tagTex, sizeAttenuation: false, depthTest: false, transparent: true })
  const coachTag = new THREE.Sprite(tagMat)
  coachTag.scale.set(0.13, 0.065, 1)
  coachTag.center.set(0.5, 0)
  coachTag.renderOrder = 5
  coachTag.visible = false
  scene.add(coachTag)
  let coachCrank = 1.3, coachWheel = 0, coachEffort = 0, coachAlpha = 0
  const coachHead = new THREE.Vector3()
  const bubbleHost = container.parentElement

  // ---------- Nachladen rund um die Kamera ----------
  const tileKey = (tx: number, tz: number) => (tx + 16384) * 32768 + (tz + 16384)

  const stream = (cx: number, cz: number, budgetMs: number) => {
    const t0 = performance.now()
    course.ensure(ride.dist + AHEAD)
    // Abschnitte: planen (für das Gelände), Gebäude/Seen bauen, weit Zurückliegendes abbauen
    for (const zn of course.zones) {
      if (zn.s1 < ride.dist - 2500 || zn.s0 > ride.dist + AHEAD - 800) continue
      if (!plans.has(zn)) plans.set(zn, planZone(zn))
    }
    for (const [zn, p] of plans) {
      if (zn.s1 < ride.dist - 1500 && Math.hypot(p.cx - cx, p.cz - cz) > RADIUS + TILE + 500) {
        dropPlan(p)
        if (p.lake) lakes = lakes.filter(l => l !== p.lake)
        plans.delete(zn)
      } else if (!p.group && templates && zn.s0 < ride.dist + 2500 && zn.s1 > ride.dist - 1000) buildPlan(p, templates)
    }
    // Straße
    const k0 = Math.floor((ride.dist - 300) / CHUNK), k1 = Math.floor((ride.dist + RADIUS + 200) / CHUNK)
    for (const [k, ms] of chunks) if (k < k0 || k > k1) { for (const m of ms) { scene.remove(m); m.geometry.dispose() } chunks.delete(k) }
    for (let k = k0; k <= k1; k++) if (!chunks.has(k)) chunks.set(k, [ribbon(k, W + 1.3, 0.03, vergeMat), ribbon(k, W, 0.06, roadMat)])
    // Kilometertafeln rechts am Rand
    const m0 = Math.max(1, Math.ceil((ride.dist - 200) / 1000)), m1 = Math.floor((ride.dist + RADIUS) / 1000)
    for (const [km, o] of kmSigns) if (km < m0 || km > m1) { o.obj.forEach(x => scene.remove(x)); o.dispose(); kmSigns.delete(km) }
    for (let km = m0; km <= m1; km++) if (!kmSigns.has(km)) {
      const f = course.frame(km * 1000)
      const bx = f.x + f.rx * (W + 2.4), bz = f.z + f.rz * (W + 2.4)
      const y = roadH(bx, bz)
      const post = new THREE.Mesh(kmPostGeo, postMat)
      post.position.set(bx, y + 1.2, bz)
      const ts = textSprite(`${km} km`, 5)
      ts.sprite.position.set(bx, y + 3.6, bz)
      scene.add(post, ts.sprite)
      kmSigns.set(km, { obj: [post, ts.sprite], dispose: ts.dispose })
    }
    // Kacheln: abbauen, was zu weit weg ist; nächste fehlende bauen (über mehrere Bilder verteilt)
    for (const [k, t] of tiles) {
      const dx = (t.tx + 0.5) * TILE - cx, dz = (t.tz + 0.5) * TILE - cz
      if (Math.hypot(dx, dz) > RADIUS + TILE * 1.2) {
        if (t === jobTile) { job = null; jobTile = null }
        dropTile(t); tiles.delete(k)
      }
    }
    if (!templates) return // erst bauen, wenn die Bäume bereit sind
    while (performance.now() - t0 < budgetMs) {
      if (!job) {
        let best: [number, number] | null = null, bestD = Infinity
        const r = Math.ceil(RADIUS / TILE) + 1
        const ctx = Math.floor(cx / TILE), ctz = Math.floor(cz / TILE)
        for (let tx = ctx - r; tx <= ctx + r; tx++) for (let tz = ctz - r; tz <= ctz + r; tz++) {
          if (tiles.has(tileKey(tx, tz))) continue
          const dx = Math.max(tx * TILE - cx, 0, cx - (tx + 1) * TILE), dz = Math.max(tz * TILE - cz, 0, cz - (tz + 1) * TILE)
          const d = Math.hypot(dx, dz)
          if (d < RADIUS && d < bestD) { bestD = d; best = [tx, tz] }
        }
        if (!best) { firstFill = false; break }
        const tile: Tile = { tx: best[0], tz: best[1], group: new THREE.Group(), ims: [], geo: null }
        tiles.set(tileKey(tile.tx, tile.tz), tile)
        scene.add(tile.group)
        job = buildTile(tile); jobTile = tile
        // beim ersten Aufbau nur bis ~600 m warten, der Rest kommt danach Stück für Stück
        if (firstFill && bestD > 600) firstFill = false
      }
      if (job.next().done) { job = null; jobTile = null }
    }
  }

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
    if (!Q.adaptive || frozen || dt > 0.25 || document.hidden || firstFill) return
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

  // Strecke zur laufenden Fahrt (beim Umschalten der Ansicht bleibt die Position erhalten)
  const startKey = getState().player.startedAt ?? ''
  if (ride.key !== startKey) { ride.key = startKey; ride.dist = 0; ride.v = 0; ride.coach.active = false }
  resetCourse(ride.key)
  const perf = { stream: 0, render: 0, other: 0 }
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__ks3d = { perf, scene, bike, THREE, ride, get course() { return course }, tiles, plans }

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
    // neue Fahrt → neue Strecke, am Start beginnen
    const key = p.startedAt ?? ''
    if (ride.key !== key) { ride.key = key; ride.dist = 0; ride.v = 0; ride.coach.active = false; resetCourse(key); camInit = false }
    const riding = p.status === 'riding' && !st.dataStale
    const power = riding ? tel.power ?? 0 : 0
    ride.grade = gradeAt(ride.dist)
    const mass = (st.settings?.weightKg || 78) + RIDER.bikeKg
    ride.v = p.status === 'paused' ? 0 : nextSpeed(ride.v, power, ride.grade, mass, dt)
    ride.dist += ride.v * dt
    ride.zone = course.zoneAt(ride.dist).type

    const cadence = riding ? tel.cadence ?? 0 : 0
    effort += ((cadence > 0 ? 1 : 0) - effort) * Math.min(1, dt * 2)
    crank = (crank + dt * cadence / 60 * Math.PI * 2) % (Math.PI * 2)
    wheelAngle = (wheelAngle + ride.v * dt / BIKE_WHEEL_RADIUS) % (Math.PI * 2)

    const { p: cp, t: bt, r: br } = frameAt(ride.dist)
    const bx = cp.x + br.x * LANE, bz = cp.z + br.z * LANE
    const by = roadY(bx, bz)
    bike.group.position.set(bx, by, bz)
    bike.group.lookAt(bx + bt.x, by + ride.grade / 100, bz + bt.z)
    bike.update(crank, wheelAngle, effort)

    // ---------- Coach als Geist-Mitfahrer ----------
    const ci = st.settings ? coachRideInfo(p, st.settings) : null
    const c = ride.coach
    const show = !!ci && ci.resyncKey !== 'none'
    coachAlpha += ((show ? 1 : 0) - coachAlpha) * Math.min(1, dt * 2.5)
    if (ci && show) {
      // neuer Abschnitt (Ziel-Watt) oder neue Fahrt → Coach startet neben dir
      if (!c.active || c.sync !== ci.resyncKey + key) { c.dist = ride.dist; c.v = ride.v; c.sync = ci.resyncKey + key }
      c.active = true
      c.label = ci.label
      c.v = p.status === 'paused' ? 0 : nextSpeed(c.v, p.status === 'riding' ? ci.power : 0, gradeAt(c.dist), mass, dt)
      c.dist += c.v * dt
      const cCad = p.status === 'riding' && ci.power > 0 ? ci.cadence : 0
      coachEffort += ((cCad > 0 ? 1 : 0) - coachEffort) * Math.min(1, dt * 2)
      coachCrank = (coachCrank + dt * cCad / 60 * Math.PI * 2) % (Math.PI * 2)
      coachWheel = (coachWheel + c.v * dt / BIKE_WHEEL_RADIUS) % (Math.PI * 2)
    } else c.active = false
    coachBike.group.visible = coachTag.visible = c.active && coachAlpha > 0.02
    if (coachBike.group.visible) {
      const cGrade = gradeAt(c.dist)
      const { p: qp, t: qt, r: qr } = frameAt(c.dist)
      const qx = qp.x + qr.x * COACH_LANE, qz = qp.z + qr.z * COACH_LANE
      const qy = roadY(qx, qz)
      coachBike.group.position.set(qx, qy, qz)
      coachBike.group.lookAt(qx + qt.x, qy + cGrade / 100, qz + qt.z)
      coachBike.update(coachCrank, coachWheel, coachEffort)
      ghostMat.opacity = 0.5 * coachAlpha
      tagMat.opacity = coachAlpha
      coachTag.position.set(qx, qy + 1.95, qz)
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
    } else if (bubbleHost) bubbleHost.dataset.coach = '0'

    // Windräder drehen sich
    for (const pl of plans.values()) for (const r of pl.rotors) r.rotation.z += dt * 1.4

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

    // Landschaft nachladen: beim ersten Aufbau großzügig, danach wenige Millisekunden je Bild
    const tS = performance.now()
    stream(camPos.x, camPos.z, firstFill ? 300 : 4)
    const tR = performance.now()
    renderer.render(scene, camera)
    if (import.meta.env.DEV) { const tE = performance.now(); perf.stream = Math.max(perf.stream, tR - tS); perf.render = Math.max(perf.render, tE - tR); perf.other = Math.max(perf.other, tS - now) }
    ride.lastFrameAt = now
  }
  raf = requestAnimationFrame(frame)

  return {
    setTime(t: TimeId) { timeId = t; timeDef = resolveTime(t); setTimeDef() },
    dispose() {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      for (const t of tiles.values()) dropTile(t)
      for (const ms of chunks.values()) for (const m of ms) m.geometry.dispose()
      for (const p of plans.values()) dropPlan(p)
      for (const k of kmSigns.values()) k.dispose()
      if (arch) disposeTree(arch)
      if (templates) for (const t of Object.values(templates)) for (const p of t.parts) { p.geo.dispose(); (Array.isArray(p.mat) ? p.mat : [p.mat]).forEach(m => m.dispose()) }
      sharedGeos.forEach(g => g.dispose())
      sharedMats.forEach(m => { (m as THREE.MeshLambertMaterial).map?.dispose(); m.dispose() })
      if (clouds) disposeTree(clouds.group)
      disposeTree(sky.mesh)
      bike.dispose()
      coachBike.dispose()
      tagTex.dispose(); tagMat.dispose()
      if (bubbleHost) bubbleHost.dataset.coach = '0'
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
