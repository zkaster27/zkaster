import '@fontsource-variable/martian-mono/wdth.css'
import '@fontsource-variable/inter'
import 'lenis/dist/lenis.css'
import './style.css'
import Lenis from 'lenis'

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
if (!reduced) new Lenis({ lerp: 0.11, anchors: true, autoRaf: true })

// The redaction bars close over the public values as the ledger scrolls into view.
const ledger = document.querySelector<HTMLElement>('[data-ledger]')
const bars = ledger ? [...ledger.querySelectorAll<HTMLElement>('.redact')] : []
function cover() {
  if (!ledger) return
  const r = ledger.getBoundingClientRect()
  const p = Math.min(1, Math.max(0, (innerHeight * 0.82 - r.top) / (innerHeight * 0.5)))
  bars.forEach((b, i) => b.style.setProperty('--cover', String(Math.min(1, Math.max(0, p * 1.7 - i * 0.3)))))
}

// The bar gets out of the way while reading down and comes back on the way up.
const navEl = document.querySelector<HTMLElement>('.nav')
let lastY = scrollY
function nav() {
  const y = scrollY
  if (y < 80 || y < lastY - 2) navEl?.classList.remove('away')
  else if (y > lastY + 2) navEl?.classList.add('away')
  lastY = y
}

const canvas = document.querySelector<HTMLCanvasElement>('#gl')!
function onScroll() {
  cover()
  nav()
}
addEventListener('scroll', onScroll, { passive: true })
addEventListener('resize', onScroll)
onScroll()

// Paint copy, navigation and the still from the same V2 scene first. The
// links and scroll effects also work if WebGL or the scene chunk is unavailable.
function startScene() {
  if (document.hidden) {
    document.addEventListener('visibilitychange', startScene, { once: true })
    return
  }
  void import('./scene')
    .then(({ start }) => start(canvas, { reduced }))
    .catch(() => canvas.hidden = true)
}
requestAnimationFrame(() => {
  if ('requestIdleCallback' in window) requestIdleCallback(startScene, { timeout: 800 })
  else setTimeout(startScene, 20)
})
