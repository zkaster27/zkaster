import { useEffect, useMemo, useState } from 'react'
import { loadMarket, markStale, sampleMarket, type Coin, type Interval, type Market } from './market'

export { COINS, INTERVALS, LEVERAGE_CAP, sampleMarket } from './market'
export type { Candle, Coin, Interval, Level, Market } from './market'
export * from './paper'

/** Poll only while the market is visible. Keep last prices labeled stale on failure. */
export function useMarket(coin: Coin, interval: Interval = '1h', enabled = true): Market {
  const fallback = useMemo(() => sampleMarket(coin, interval), [coin, interval])
  const [quote, setQuote] = useState<Market | null>(null)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    let request: AbortController | undefined
    const stale = () => setQuote((current) => current && markStale(current))

    async function refresh() {
      if (!active || request || document.hidden) return
      const controller = new AbortController()
      request = controller
      const timeout = setTimeout(() => controller.abort(), 7_000)
      try {
        const result = await loadMarket(coin, interval, controller.signal)
        if (active && !controller.signal.aborted) setQuote(result)
      } catch {
        controller.abort()
        if (active) stale()
      } finally {
        clearTimeout(timeout)
        request = undefined
        if (active) timer = setTimeout(refresh, 10_000)
      }
    }
    function visibilityChanged() {
      clearTimeout(timer)
      if (document.hidden) stale()
      else void refresh()
    }
    // Defer one tick so StrictMode's test mount does not send duplicate requests.
    timer = setTimeout(refresh, 0)
    document.addEventListener('visibilitychange', visibilityChanged)
    window.addEventListener('offline', stale)
    window.addEventListener('online', visibilityChanged)
    return () => {
      active = false
      request?.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('offline', stale)
      window.removeEventListener('online', visibilityChanged)
    }
  }, [coin, interval, enabled])

  if (!enabled || quote?.coin !== coin || quote.interval !== interval) return fallback
  return quote.updatedAt && Date.now() - quote.updatedAt > 30_000 ? markStale(quote) : quote
}
