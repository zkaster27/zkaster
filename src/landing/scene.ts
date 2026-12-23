import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

// One fixed canvas over the whole page. The coin and the loose pieces around it
// take their colours from whichever page background is behind each pixel, so the
// coin inverts exactly along the line where two sections meet.

const BG: Record<string, number> = { orange: 0, carbon: 1, bone: 2 }
const ORANGE = '#ff6a00'
const CARBON = '#0b0806'
const BONE = '#f2ebe4'
const FOV = 30
const DIST = 10
const COIN_R = 1.045

export function start(canvas: HTMLCanvasElement, opts: { reduced: boolean }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.toneMapping = THREE.NoToneMapping
  const scene = new THREE.Scene()
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.34
  const cam = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100)
  cam.position.set(0, 0, DIST)
  const key = new THREE.DirectionalLight(0xffffff, 2.3)
  key.position.set(-3.5, 4.5, 6)
  const fill = new THREE.DirectionalLight(0xffffff, 0.45)
  fill.position.set(4, -1.5, 5)
  scene.add(key, fill)

  const shared = { uEdge: { value: -1e6 }, uTop: { value: 0 }, uBot: { value: 0 } }
  function themed(
    cols: [string, string, string],
    darkSpec: number,
    params: THREE.MeshPhysicalMaterialParameters,
  ) {
    const m = new THREE.MeshPhysicalMaterial(params)
    const own = {
      uC0: { value: new THREE.Color(cols[0]) },
      uC1: { value: new THREE.Color(cols[1]) },
      uC2: { value: new THREE.Color(cols[2]) },
      uDarkSpec: { value: darkSpec },
    }
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, shared, own)
      s.fragmentShader = s.fragmentShader
        .replace(
          'void main() {',
          'uniform float uEdge;uniform float uTop;uniform float uBot;uniform vec3 uC0;uniform vec3 uC1;uniform vec3 uC2;uniform float uDarkSpec;\nvoid main() {',
        )
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\nfloat th = gl_FragCoord.y > uEdge ? uTop : uBot;\nfloat tD = (th > 0.5 && th < 1.5) ? 1.0 : 0.0;\ndiffuseColor.rgb = th < 0.5 ? uC0 : (th < 1.5 ? uC1 : uC2);',
        )
        .replace(
          '#include <lights_physical_fragment>',
          '#include <lights_physical_fragment>\nmaterial.specularColor *= mix(1.0, uDarkSpec, tD);\nmaterial.specularF90 *= mix(1.0, uDarkSpec, tD);\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= mix(1.0, uDarkSpec, tD);\n#endif',
        )
    }
    return m
  }
  // [on orange, on carbon, on bone]
  const bodyMat = themed([CARBON, ORANGE, CARBON], 0.08, {
    roughness: 0.3,
    clearcoat: 1,
    clearcoatRoughness: 0.14,
  })
  const pupilMat = themed([BONE, BONE, ORANGE], 1, { roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.1 })
  const bitMat = themed([CARBON, ORANGE, CARBON], 0.08, { roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.2 })
  const bitMat2 = themed([BONE, BONE, ORANGE], 1, { roughness: 0.28, clearcoat: 0.8 })

  // coin: a bevelled disc with a D-shaped hole, and a ball floating in the hole
  const coin = new THREE.Group()
  {
    const N = 180
    const outer: THREE.Vector2[] = []
    const hole: THREE.Vector2[] = []
    for (let i = 0; i < N; i++) {
      const a = Math.PI + (i / N) * Math.PI * 2
      outer.push(new THREE.Vector2(Math.cos(a), Math.sin(a)))
    }
    for (let i = 0; i <= 90; i++) {
      const a = Math.PI / 2 - (i / 90) * Math.PI
      hole.push(new THREE.Vector2(0.02 + 0.78 * Math.cos(a), 0.78 * Math.sin(a)))
    }
    const shape = new THREE.Shape(outer)
    shape.holes.push(new THREE.Path(hole))
    const depth = 0.24
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: 0.045,
      bevelSize: 0.045,
      bevelSegments: 8,
      curveSegments: 128,
    })
    geo.translate(0, 0, -depth / 2)
    coin.add(new THREE.Mesh(geo, bodyMat))
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.19, 64, 48), pupilMat)
    pupil.position.set(0.4, 0, 0)
    coin.add(pupil)
  }
  scene.add(coin)

  // loose pieces drifting through the whole page
  type Bit = { x: number; y: number; z: number; r: number; sp: number; ph: number }
  const rand = (() => {
    let s = 7
    return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  })()
  const makeBits = (n: number, mat: THREE.Material) => {
    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 40, 28), mat, n)
    const bits: Bit[] = []
    for (let i = 0; i < n; i++)
      bits.push({
        x: (rand() < 0.5 ? -1 : 1) * (3 + rand() * 4.6),
        y: (rand() - 0.5) * 11,
        z: -5.5 + rand() * 6.5,
        r: 0.045 + rand() * rand() * 0.2,
        sp: 0.2 + rand() * 0.5,
        ph: rand() * 6.28,
      })
    scene.add(mesh)
    return { mesh, bits }
  }
  const fields = [makeBits(7, bitMat), makeBits(5, bitMat2)]

  // order book: two walls of bars that sit in the page where [data-book] is
  const bookEl = document.querySelector<HTMLElement>('[data-book]')
  const SIDE = 34
  const book = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    SIDE * 2,
  )
  {
    const bone = new THREE.Color(BONE)
    const orange = new THREE.Color(ORANGE)
    for (let i = 0; i < SIDE * 2; i++) book.setColorAt(i, i < SIDE ? bone : orange)
  }
  book.frustumCulled = false
  const bookGroup = new THREE.Group()
  bookGroup.add(book)
  scene.add(bookGroup)

  const sections = [...document.querySelectorAll<HTMLElement>('[data-bg]')]
  const anchors = [...document.querySelectorAll<HTMLElement>('[data-coin]')]
  const nav = document.querySelector<HTMLElement>('.nav')
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 }
  addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1
    pointer.y = (e.clientY / innerHeight) * 2 - 1
  })

  let dirty = true
  let queued = 0
  let rects: DOMRect[] = []
  let poses: Array<{a: HTMLElement; r: DOMRect}> = []
  let bookRect: DOMRect | undefined
  const idx = sections.map((el) => BG[el.dataset.bg ?? 'carbon'])
  function invalidate() {
    dirty = true
    if (!queued && !document.hidden) queued = requestAnimationFrame(frame)
  }
  let vw = 0
  let vh = 0
  const resize = () => {
    vw = innerWidth
    vh = innerHeight
    renderer.setPixelRatio(Math.min(devicePixelRatio, vw < 720 ? 1.5 : 2))
    renderer.setSize(vw, vh, false)
    cam.aspect = vw / vh
    cam.updateProjectionMatrix()
    invalidate()
  }
  addEventListener('resize', resize)
  addEventListener('scroll', invalidate, { passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(queued)
      queued = 0
    } else invalidate()
  })
  const observer = new ResizeObserver(invalidate)
  for (const el of [...sections, ...anchors]) observer.observe(el)
  if (bookEl) observer.observe(bookEl)
  document.fonts.ready.then(invalidate)
  resize()

  const m4 = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const v3 = new THREE.Vector3()
  const s3 = new THREE.Vector3()
  const state = { x: 0, y: 0, s: 1, yaw: -0.6, pitch: -0.16, ready: false }
  let last = performance.now() / 1000

  function frame(now: number) {
    queued = 0
    if (document.hidden) return
    if (!opts.reduced) queued = requestAnimationFrame(frame)
    const t = now / 1000
    if (!dirty && vw < 720 && t - last < 0.031) return
    if (dirty) {
      rects = sections.map((el) => el.getBoundingClientRect())
      poses = anchors.map((a) => ({ a, r: a.getBoundingClientRect() }))
      bookRect = bookEl?.getBoundingClientRect()
      dirty = false
    }
    const dt = Math.min(0.05, t - last)
    last = t
    const wpp = (2 * DIST * Math.tan((FOV * Math.PI) / 360)) / vh
    const k = 1 - Math.exp(-dt * 5.5)
    pointer.sx += (pointer.x - pointer.sx) * k
    pointer.sy += (pointer.y - pointer.sy) * k

    // coin follows the anchor nearest the middle of the screen
    // Between two anchors the coin travels with the scroll, so it crosses the
    // line between sections under the reader's control.
    type Pose = { d: number; x: number; y: number; s: number; yaw: number; pitch: number }
    let p1: Pose | null = null
    let p2: Pose | null = null
    for (const { a, r } of poses) {
      if (!r.width) continue
      const d = Math.abs(r.top + r.height / 2 - vh / 2)
      if (p2 && d >= p2.d) continue
      const sway = opts.reduced ? 0 : Math.sin(t * 0.55) * 0.12
      const turn = scrollY * 0.0011 * (a.dataset.spin ? 2.4 : 1)
      const pose: Pose = {
        d,
        x: (r.left + r.width / 2 - vw / 2) * wpp,
        y: -(r.top + r.height / 2 - vh / 2) * wpp,
        s: (r.width * wpp) / 2 / COIN_R,
        yaw: a.classList.contains('end-coin')
          ? Math.round(state.yaw / (Math.PI * 2)) * Math.PI * 2 + pointer.sx * 0.28
          : Number(a.dataset.yaw ?? 0) + turn + sway + pointer.sx * 0.32,
        pitch: Number(a.dataset.pitch ?? 0) + pointer.sy * 0.22,
      }
      if (!p1 || d < p1.d) {
        p2 = p1
        p1 = pose
      } else p2 = pose
    }
    if (p1) {
      let b = 0
      if (p2 && p1.d + p2.d > 0) {
        const u = Math.min(1, Math.max(0, (p1.d / (p1.d + p2.d) - 0.2) / 0.3))
        b = u * u * (3 - 2 * u) * 0.5
      }
      const mix = (k: 'x' | 'y' | 's' | 'yaw' | 'pitch') => p1![k] + ((p2 ? p2[k] : p1![k]) - p1![k]) * b
      const tx = mix('x')
      const ty = mix('y')
      const ts = mix('s')
      const yaw = mix('yaw')
      const pitch = mix('pitch')
      if (!state.ready) Object.assign(state, { x: tx, y: ty, s: ts, yaw, pitch, ready: true })
      const kp = opts.reduced ? 1 : 1 - Math.exp(-dt * 7)
      state.x += (tx - state.x) * kp
      state.y += (ty - state.y) * kp
      state.s += (ts - state.s) * kp
      state.yaw += (yaw - state.yaw) * kp
      state.pitch += (pitch - state.pitch) * kp
    }
    coin.position.set(state.x, state.y, 0)
    coin.scale.setScalar(state.s)
    coin.rotation.set(state.pitch, state.yaw, 0)

    // which background is behind what
    const coinY = vh / 2 - state.y / wpp
    let edge = -1
    let edgeD = Infinity
    for (let i = 1; i < sections.length; i++) {
      const y = rects[i].top
      if (idx[i] === idx[i - 1] || y <= 0 || y >= vh) continue
      const d = Math.abs(y - coinY)
      if (d < edgeD) {
        edgeD = d
        edge = i
      }
    }
    const at = (y: number) => {
      for (let i = 0; i < sections.length; i++) if (rects[i].top <= y && rects[i].bottom > y) return i
      return scrollY < 10 ? 0 : sections.length - 1
    }
    if (edge > 0) {
      shared.uEdge.value = (vh - rects[edge].top) * renderer.getPixelRatio()
      shared.uTop.value = idx[edge - 1]
      shared.uBot.value = idx[edge]
    } else {
      shared.uEdge.value = -1e6
      shared.uTop.value = idx[at(vh / 2)]
    }
    const theme = idx[at(40)] === 1 ? 'dark' : 'light'
    if (nav && nav.dataset.theme !== theme) nav.dataset.theme = theme

    // drifting pieces: wrap vertically so they keep passing as the page scrolls
    for (const f of fields) {
      f.bits.forEach((b, i) => {
        const depth = (b.z + 5.5) / 6.5
        const span = 11
        let y = b.y + scrollY * 0.0016 * (0.5 + depth) + (opts.reduced ? 0 : Math.sin(t * b.sp + b.ph) * 0.18)
        y = ((((y + span / 2) % span) + span) % span) - span / 2
        v3.set(b.x - pointer.sx * 0.25 * (0.4 + depth), y + pointer.sy * 0.18 * (0.4 + depth), b.z)
        s3.setScalar(b.r)
        f.mesh.setMatrixAt(i, m4.compose(v3, q, s3))
      })
      f.mesh.instanceMatrix.needsUpdate = true
    }

    // order book
    if (bookRect) {
      const r = bookRect
      bookGroup.visible = r.bottom > -vh * 0.2 && r.top < vh * 1.2 && r.width > 0
      if (bookGroup.visible) {
        const unit = (r.width * wpp) / (SIDE * 2 + 1.4)
        const maxH = (r.height * wpp) / unit
        bookGroup.position.set((r.left + r.width / 2 - vw / 2) * wpp, -(r.bottom - vh / 2) * wpp, -0.6)
        bookGroup.scale.setScalar(unit)
        bookGroup.rotation.x = -0.3
        for (let side = 0; side < 2; side++)
          for (let i = 0; i < SIDE; i++) {
            const base = 0.07 + 0.93 * Math.pow((i + 1) / SIDE, 1.35)
            const wob = opts.reduced
              ? 0
              : 0.11 * Math.sin(t * 0.9 + i * 0.55 + side * 2.1) + 0.06 * Math.sin(t * 1.7 + i * 1.3 + side)
            const h = Math.max(0.05, maxH * 0.92 * base * (1 + wob))
            const x = (side ? 1 : -1) * (0.7 + i + 0.5)
            v3.set(x, h / 2, 0)
            s3.set(0.8, h, 1.4)
            book.setMatrixAt(side * SIDE + i, m4.compose(v3, q, s3))
          }
        book.instanceMatrix.needsUpdate = true
      }
    }

    renderer.render(scene, cam)
    if (!canvas.hasAttribute('data-ready')) canvas.setAttribute('data-ready', '')
  }
}
