// Himmel (Verlauf, Sonne/Mond, Sterne) und Wolken für die 3D-Ansicht. Übernommen aus WaterRowerStudio,
// ohne das Wasser (die Radstrecken liegen an Land).
import * as THREE from 'three'
import type { TimeDef } from './worlds'

// ---------- Himmel ----------
export function buildSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color() },
      uSunDisc: { value: 1 }, uStars: { value: 0 }, uTime: { value: 0 },
    },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uTop, uHorizon, uSunDir, uSunColor;
      uniform float uSunDisc, uStars, uTime;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = mix(uHorizon, uTop, pow(clamp(d.y, 0.0, 1.0), 0.55));
        if (d.y < 0.0) col = mix(uHorizon, uHorizon * 0.75, clamp(-d.y * 4.0, 0.0, 1.0));
        float sd = max(dot(d, normalize(uSunDir)), 0.0);
        col += uSunColor * (pow(sd, 10.0) * 0.22 + pow(sd, 90.0) * 0.35) * uSunDisc;
        col += uSunColor * smoothstep(0.99935, 0.9997, sd) * 3.0 * uSunDisc;
        if (uStars > 0.0 && d.y > 0.0) {
          vec3 c = floor(d * 300.0);
          float h = fract(sin(dot(c, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float star = step(0.9978, h) * smoothstep(0.02, 0.3, d.y);
          col += vec3(star * (0.55 + 0.45 * sin(uTime * 1.7 + h * 90.0)) * uStars);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  })
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(2000, 40, 20), mat)
  mesh.frustumCulled = false
  mesh.renderOrder = -10
  return { mesh, mat }
}

// ---------- Wolken ----------
export function buildClouds(count = 22) {
  const cv = document.createElement('canvas')
  cv.width = 256; cv.height = 128
  const g = cv.getContext('2d')!
  const blob = (x: number, y: number, r: number, a: number) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r)
    gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
  }
  for (const [x, y, r, a] of [[70, 76, 44, 0.9], [118, 60, 54, 0.95], [168, 72, 46, 0.9], [205, 84, 34, 0.8], [40, 88, 28, 0.7], [140, 88, 50, 0.7]]) blob(x, y, r, a)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, fog: false, transparent: true, depthWrite: false })
  const group = new THREE.Group()
  let seed = 11
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  for (let i = 0; i < count; i++) {
    const s = new THREE.Sprite(mat)
    const a = rnd() * Math.PI * 2, r = 1300 + rnd() * 400
    s.position.set(Math.cos(a) * r, 160 + rnd() * 320, Math.sin(a) * r)
    const w = 260 + rnd() * 320
    s.scale.set(w, w * 0.42, 1)
    s.renderOrder = -9
    group.add(s)
  }
  return { group, mat }
}

// ---------- Tageszeit anwenden ----------
export function applyTime(o: {
  td: TimeDef; fogScale: number
  scene: THREE.Scene; hemi: THREE.HemisphereLight; sun: THREE.DirectionalLight
  sky: THREE.ShaderMaterial; clouds: THREE.SpriteMaterial | null
}) {
  const { td } = o
  const horizon = new THREE.Color(td.skyHorizon), top = new THREE.Color(td.skyTop)
  const fog = o.scene.fog as THREE.Fog
  fog.color.copy(horizon)
  fog.near = td.fogNear * o.fogScale
  fog.far = td.fogFar * o.fogScale
  const sunDir = new THREE.Vector3(...td.sunDir).normalize()
  o.sky.uniforms.uTop.value.copy(top)
  o.sky.uniforms.uHorizon.value.copy(horizon)
  o.sky.uniforms.uSunDir.value.copy(sunDir)
  o.sky.uniforms.uSunColor.value.set(td.sunColor)
  o.sky.uniforms.uSunDisc.value = td.sunDisc
  o.sky.uniforms.uStars.value = td.stars
  o.hemi.color.set(td.hemiSky); o.hemi.groundColor.set(td.hemiGround); o.hemi.intensity = td.hemiIntensity
  o.sun.color.set(td.sunColor); o.sun.intensity = td.sunIntensity
  o.sun.position.copy(sunDir).multiplyScalar(500)
  if (o.clouds) { o.clouds.color.set(td.clouds); o.clouds.opacity = td.cloudOpacity }
}
