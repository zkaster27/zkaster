import { useEffect, useState } from 'react'

export type Snapshot<T> = { data: T; at: number; expires: number }
export type LiveRead<T> = {
  interval: number
  recent?: () => Snapshot<T> | undefined
  load: (signal: AbortSignal) => Promise<Snapshot<T>>
  watch: (current: () => Snapshot<T> | undefined, publish: (snapshot: Snapshot<T>) => void) => () => void
}

type State<T> = { source?: LiveRead<T>; data?: T; at?: number; busy: boolean }
const visible = () => typeof document !== 'undefined' && !document.hidden && navigator.onLine

// Bootstrap with HTTP, then only request another snapshot after silence.
// An expired, hidden or mismatched source can never supply a displayed value.
export function useLiveRead<T>(source: LiveRead<T>, enabled = true) {
  const [revision, retry] = useState(0)
  const [feed, setFeed] = useState<State<T>>(() => ({
    source,
    ...(enabled && visible() ? source.recent?.() : undefined),
    busy: enabled,
  }))
  useEffect(() => {
    let next: ReturnType<typeof setTimeout>, expiry: ReturnType<typeof setTimeout>
    let request: AbortController | undefined
    let last: Snapshot<T> | undefined
    let unsubscribe: (() => void) | undefined
    function stop() {
      clearTimeout(next)
      clearTimeout(expiry)
      request?.abort()
      request = undefined
      unsubscribe?.()
      unsubscribe = undefined
      last = undefined
    }
    function schedule() {
      clearTimeout(next)
      next = setTimeout(read, source.interval)
    }
    function display(snapshot: Snapshot<T>, busy = false) {
      last = snapshot
      setFeed({ source, ...snapshot, busy })
      clearTimeout(expiry)
      expiry = setTimeout(
        () => {
          last = undefined
          setFeed(({ busy }) => ({ source, busy }))
        },
        Math.max(0, snapshot.expires - Date.now()),
      )
    }
    function publish(snapshot: Snapshot<T>) {
      if (!visible() || snapshot.expires <= Date.now() || (last && snapshot.at < last.at)) return
      if (last && snapshot.at === last.at && snapshot.expires === last.expires) {
        last = snapshot
        setFeed((prev) => ({ ...prev, data: snapshot.data }))
        return
      }
      request?.abort()
      request = undefined
      display(snapshot)
      schedule()
    }
    async function read() {
      const controller = new AbortController()
      request = controller
      const deadline = setTimeout(() => controller.abort(), 8000)
      setFeed((prev) => ({ ...prev, busy: true }))
      try {
        const snapshot = await source.load(controller.signal)
        if (request !== controller) return
        controller.signal.throwIfAborted()
        if (snapshot.expires <= Date.now()) throw Error('Snapshot expired')
        display(snapshot)
      } catch {
        if (request === controller) {
          last = undefined
          setFeed({ source, busy: false })
        }
      } finally {
        clearTimeout(deadline)
        if (request === controller) {
          request = undefined
          schedule()
        }
      }
    }
    function resume() {
      stop()
      const active = enabled && visible()
      const saved = active ? source.recent?.() : undefined
      if (saved) display(saved, true)
      else setFeed({ source, busy: active })
      if (!active) return
      unsubscribe = source.watch(() => last, publish)
      void read()
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    window.addEventListener('pagehide', stop)
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) resume()
    }
    window.addEventListener('pageshow', restore)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', restore)
    }
  }, [source, enabled, revision])
  return {
    data: enabled && feed.source === source ? feed.data : undefined,
    at: enabled && feed.source === source ? feed.at : undefined,
    busy: enabled && (feed.busy || feed.source !== source),
    refresh: () => retry((n) => n + 1),
  }
}
