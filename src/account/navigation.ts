import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { Coin, Interval } from '../markets/market'
import { pages } from './routes'

// Only harmless view preferences survive a route change. Credentials,
// approvals, order drafts and transfer amounts belong to the mounted screen.
type Views = {
  coin?: Coin
  interval?: Interval
  filter?: string
  today?: boolean
  ledger?: string
}
export const ViewContext = createContext<Views | null>(null)
export function useView<K extends keyof Views>(key: K, initial: Required<Views>[K]) {
  const views = useContext(ViewContext)
  const [value, set] = useState<Required<Views>[K]>(() => (views?.[key] ?? initial) as Required<Views>[K])
  function save(next: Required<Views>[K]) {
    if (views) views[key] = next
    set(next)
  }
  return [value, save] as const
}

type Visit = { entry: string; path: string; transferId?: string }
const path = () => location.pathname + location.search
export function useNavigation() {
  const views = useRef<Views>({})
  const [visit, setVisit] = useState<Visit>(() => ({ entry: crypto.randomUUID(), path: path() }))
  const positions = useRef(new Map<string, { top: number; transferId?: string; views: Views }>())
  const current = useRef(visit)
  function move(next: Visit) {
    const previous = current.current
    positions.current.set(previous.entry, {
      top: window.scrollY,
      transferId: previous.transferId,
      views: views.current,
    })
    const saved = positions.current.get(next.entry)?.views
    const page = next.path.split('?')[0]
    // Restore this visit's controls without rolling back other pages.
    const updated = { ...views.current }
    if (saved) {
      if (page === '/activity') {
        updated.filter = saved.filter
        updated.today = saved.today
      }
      if (page === '/perps' || page === '/fund-perps') {
        updated.coin = saved.coin
        updated.interval = saved.interval
        updated.ledger = saved.ledger
      }
    }
    views.current = updated
    current.current = next
    setVisit(next)
  }
  function navigate(url: string, transferId?: string) {
    const entry = crypto.randomUUID()
    history.pushState({ entry }, '', url)
    move({ entry, path: url, transferId })
  }
  useLayoutEffect(() => {
    const old = history.scrollRestoration
    history.scrollRestoration = 'manual'
    history.replaceState({ ...history.state, entry: current.current.entry }, '')
    const pop = (event: PopStateEvent) => {
      if (
        !pages.includes(location.pathname) ||
        location.hash ||
        new URLSearchParams(location.search).has('external')
      ) {
        location.reload()
        return
      }
      const entry = event.state?.entry ?? crypto.randomUUID()
      if (!event.state?.entry) history.replaceState({ ...history.state, entry }, '')
      move({ entry, path: path(), transferId: positions.current.get(entry)?.transferId })
    }
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener('popstate', pop)
      history.scrollRestoration = old
      positions.current.clear()
    }
  }, [])
  useLayoutEffect(() => {
    const top = positions.current.get(visit.entry)?.top ?? 0
    const controller = new AbortController()
    const observer = new ResizeObserver(restore)
    function stop() {
      observer.disconnect()
      controller.abort()
      clearTimeout(deadline)
    }
    function restore() {
      if (controller.signal.aborted) return
      window.scrollTo({ top, behavior: 'instant' })
      if (Math.abs(window.scrollY - top) < 1) stop()
    }
    const deadline = setTimeout(stop, 3000)
    for (const event of ['pointerdown', 'touchstart', 'wheel', 'keydown'])
      window.addEventListener(event, stop, { signal: controller.signal, passive: true })
    observer.observe(document.body)
    restore()
    return stop
  }, [visit])
  return { ...visit, navigate, views: views.current }
}
