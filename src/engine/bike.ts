// Rennrad mit Fahrer aus Grundformen (Stufe 1, ohne Blender-Modell). Blickrichtung +Z, oben +Y, rechts −X.
// Kurbel und Laufräder drehen sich; die Beine folgen den Pedalen über eine Zweigelenk-IK (Hüfte am Sattel,
// Knie nach vorn), der Oberkörper wippt leicht mit.
import * as THREE from 'three'

const WHEEL_R = 0.34
const CRANK = 0.17
const BB = new THREE.Vector3(0, 0.28, -0.06)     // Tretlager
const THIGH = 0.47, SHIN = 0.47                  // Ober-/Unterschenkel bis zur Fußsohle

export const BIKE_WHEEL_RADIUS = WHEEL_R

const UP = new THREE.Vector3(0, 1, 0)
const tmp = new THREE.Vector3()

// Zylinder der Höhe 1 entlang +Y, wird per setBetween zwischen zwei Punkte gelegt
function rod(mat: THREE.Material, r: number, seg = 8) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, seg), mat)
  return m
}
function setBetween(m: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) {
  tmp.subVectors(b, a)
  const len = tmp.length()
  m.position.copy(a).addScaledVector(tmp, 0.5)
  m.quaternion.setFromUnitVectors(UP, tmp.normalize())
  m.scale.set(1, len, 1)
}

function wheel(tire: THREE.Material, rim: THREE.Material) {
  const g = new THREE.Group()
  const t = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.015, 0.018, 8, 40), tire)
  t.rotation.y = Math.PI / 2
  g.add(t)
  const r = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.045, 0.012, 6, 36), rim)
  r.rotation.y = Math.PI / 2
  g.add(r)
  for (let i = 0; i < 8; i++) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.006, (WHEEL_R - 0.05) * 2, 0.006), rim)
    s.rotation.x = (i / 8) * Math.PI
    g.add(s)
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.1, 10), rim)
  hub.rotation.z = Math.PI / 2
  g.add(hub)
  return g
}

export interface BikeColors { frame: string; jersey: string; shorts: string; skin: string; helmet: string }
export const DEFAULT_BIKE_COLORS: BikeColors = { frame: '#e0532c', jersey: '#2f7fb3', shorts: '#1d232b', skin: '#e0b48f', helmet: '#f2f2f2' }

export class BikeRig {
  readonly group = new THREE.Group()
  private rear: THREE.Group
  private front: THREE.Group
  private crank = new THREE.Group()
  private body = new THREE.Group()  // Oberkörper (wippt)
  private legs: { thigh: THREE.Mesh; shin: THREE.Mesh; shoe: THREE.Mesh; side: number; hip: THREE.Vector3 }[] = []
  private pedalL = new THREE.Object3D()
  private pedalR = new THREE.Object3D()
  readonly materials: THREE.Material[] = []

  constructor(colors: BikeColors = DEFAULT_BIKE_COLORS, override?: THREE.Material) {
    const mat = (c: string) => { const m = override ?? new THREE.MeshLambertMaterial({ color: c }); this.materials.push(m); return m }
    const frame = mat(colors.frame), tire = mat('#1b1b1d'), metal = mat('#b9bec6'), dark = mat('#2a2d33')
    const jersey = mat(colors.jersey), shorts = mat(colors.shorts), skin = mat(colors.skin), helmet = mat(colors.helmet), shoe = mat('#202227')
    const g = this.group

    // Laufräder
    this.rear = wheel(tire, metal); this.rear.position.set(0, WHEEL_R, -0.5); g.add(this.rear)
    this.front = wheel(tire, metal); this.front.position.set(0, WHEEL_R, 0.5); g.add(this.front)

    // Rahmen
    const rearAx = new THREE.Vector3(0, WHEEL_R, -0.5), frontAx = new THREE.Vector3(0, WHEEL_R, 0.5)
    const seatTop = new THREE.Vector3(0, 0.84, -0.24), headTop = new THREE.Vector3(0, 0.88, 0.36), headBot = new THREE.Vector3(0, 0.7, 0.4)
    const tube = (a: THREE.Vector3, b: THREE.Vector3, r = 0.02, m = frame) => { const t = rod(m, r); setBetween(t, a, b); g.add(t) }
    tube(BB, seatTop, 0.022)
    tube(seatTop, headTop)
    tube(BB, headBot, 0.026)
    tube(headBot, headTop, 0.026)
    for (const sx of [-1, 1]) {
      const ax = rearAx.clone().setX(sx * 0.06)
      tube(BB, ax, 0.012)
      tube(seatTop, ax, 0.011)
      tube(headBot, frontAx.clone().setX(sx * 0.05), 0.013)
    }
    // Sattel, Lenker
    const seatPost = new THREE.Vector3(0, 0.95, -0.29)
    tube(seatTop, seatPost, 0.014, metal)
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.04, 0.27), dark)
    saddle.position.set(0, 0.97, -0.27); g.add(saddle)
    const stemEnd = new THREE.Vector3(0, 0.93, 0.47)
    tube(headTop, stemEnd, 0.014, metal)
    const bar = rod(dark, 0.013); bar.rotation.z = Math.PI / 2; bar.scale.y = 0.42; bar.position.copy(stemEnd); g.add(bar)
    for (const sx of [-1, 1]) {
      const drop = rod(dark, 0.012)
      setBetween(drop, new THREE.Vector3(sx * 0.2, 0.93, 0.47), new THREE.Vector3(sx * 0.2, 0.84, 0.5))
      g.add(drop)
    }

    // Kurbel mit Pedalen (dreht um die X-Achse)
    this.crank.position.copy(BB)
    g.add(this.crank)
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.01, 24), metal)
    ring.rotation.z = Math.PI / 2; ring.position.x = -0.06
    this.crank.add(ring)
    for (const [side, pedal] of [[1, this.pedalL], [-1, this.pedalR]] as const) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, CRANK, 0.03), dark)
      // linker Arm nach oben, rechter nach unten (180° versetzt)
      arm.position.set(side * 0.09, side * CRANK / 2, 0)
      this.crank.add(arm)
      pedal.position.set(side * 0.13, side * CRANK, 0)
      this.crank.add(pedal)
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.015, 0.06), dark)
      pedal.add(p)
    }

    // Fahrer: Oberkörper als eigene Gruppe, Beine werden jedes Bild neu gelegt
    g.add(this.body)
    const hipC = new THREE.Vector3(0, 1.02, -0.27)
    const shoulder = new THREE.Vector3(0, 1.4, 0.13)
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.3, 4, 10), jersey)
    setBetween(torso, hipC, shoulder); torso.scale.set(1, 1, 0.75)
    this.body.add(torso)
    const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), shorts)
    pelvis.position.copy(hipC); pelvis.scale.set(1.05, 0.8, 1.1)
    this.body.add(pelvis)
    const neck = new THREE.Vector3(0, 1.5, 0.22)
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 14, 10), skin)
    head.position.copy(neck).add(new THREE.Vector3(0, 0.05, 0.05)); this.body.add(head)
    const hel = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmet)
    hel.position.copy(head.position).add(new THREE.Vector3(0, 0.02, -0.01)); hel.scale.set(1, 0.9, 1.25); this.body.add(hel)
    for (const sx of [-1, 1]) {
      const sh = new THREE.Vector3(sx * 0.19, 1.38, 0.12)
      const elbow = new THREE.Vector3(sx * 0.21, 1.13, 0.3)
      const hand = new THREE.Vector3(sx * 0.2, 0.94, 0.47)
      const up = rod(jersey, 0.045); setBetween(up, sh, elbow); this.body.add(up)
      const fore = rod(skin, 0.035); setBetween(fore, elbow, hand); this.body.add(fore)
    }
    for (const side of [1, -1]) {
      const thigh = rod(shorts, 0.068, 10), shin = rod(skin, 0.048, 10)
      const sh = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.2), shoe)
      g.add(thigh, shin, sh)
      this.legs.push({ thigh, shin, shoe: sh, side, hip: new THREE.Vector3(side * 0.1, 1.0, -0.28) })
    }
    this.update(0, 0, 0)
  }

  // crank: Kurbelwinkel (rad), wheel: Radwinkel (rad), effort: 0…1 (Oberkörper-Wippen)
  update(crank: number, wheelAngle: number, effort: number) {
    this.crank.rotation.x = crank
    this.rear.rotation.x = wheelAngle
    this.front.rotation.x = wheelAngle
    this.body.position.y = Math.abs(Math.sin(crank)) * 0.012 * effort
    this.body.rotation.z = Math.sin(crank) * 0.025 * effort
    this.group.updateMatrixWorld(true)
    const foot = new THREE.Vector3(), knee = new THREE.Vector3()
    for (const leg of this.legs) {
      const pedal = leg.side > 0 ? this.pedalL : this.pedalR
      pedal.getWorldPosition(foot)
      this.group.worldToLocal(foot)
      foot.y += 0.04
      foot.x = leg.side * 0.12
      const hip = leg.hip.clone().add(this.body.position)
      // Zweigelenk-IK in der Ebene durch Hüfte und Fuß, Knie zeigt nach vorn (+Z)
      const dz = foot.z - hip.z, dy = foot.y - hip.y
      const d = Math.min(THIGH + SHIN - 0.002, Math.max(0.05, Math.hypot(dz, dy)))
      const base = Math.atan2(dy, dz)
      const a = Math.acos(Math.min(1, Math.max(-1, (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d))))
      const k1 = base + a, k2 = base - a
      const k = Math.cos(k1) > Math.cos(k2) ? k1 : k2   // Lösung mit dem Knie weiter vorn
      knee.set(leg.side * 0.11, hip.y + Math.sin(k) * THIGH, hip.z + Math.cos(k) * THIGH)
      setBetween(leg.thigh, hip, knee)
      setBetween(leg.shin, knee, foot)
      leg.shoe.position.copy(foot).add(new THREE.Vector3(0, -0.01, 0.04))
    }
  }

  dispose() {
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose() })
    for (const m of new Set(this.materials)) m.dispose()
  }
}
