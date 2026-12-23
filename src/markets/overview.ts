import { COINS, loadTickers, loadTrend, readTickers, readTrends, type Trends } from './market'

export type PublicSnapshot<T> = { at: number; data: T }

// Public display data only. Keep its original timestamp across navigation.
export function overviewReader<T>(
  path: 'tickers' | 'trends',
  interval: number,
  parse: (raw: unknown) => T,
  direct: (signal: AbortSignal) => Promise<T>,
) {
  let last: PublicSnapshot<T> | undefined
  const lifetime = 2 * interval
  function remember(snapshot: PublicSnapshot<T>) {
    if (!last || last.at <= snapshot.at || last.at > Date.now()) last = snapshot
    return last
  }
  return {
    interval,
    remember,
    recent() {
      const age = last && Date.now() - last.at
      return age !== undefined && age >= 0 && age < lifetime ? last : undefined
    },
    async load(signal: AbortSignal) {
      let snapshot: PublicSnapshot<T>
      try {
        const response = await fetch('/api/stealth/markets/' + path, {
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error()
        const { at, data } = await response.json()
        if (!Number.isSafeInteger(at) || at > Date.now() + 1000 || Date.now() - at >= lifetime) throw Error()
        snapshot = { at: Math.min(at, Date.now()), data: parse(data) }
      } catch {
        // Static previews, an older server or a failed feed still have the direct public reader.
        signal.throwIfAborted()
        snapshot = { at: Date.now(), data: await direct(signal) }
      }
      signal.throwIfAborted()
      if (Date.now() - snapshot.at >= lifetime) throw Error('Market data expired')
      return remember(snapshot)
    },
  }
}

export const tickers = overviewReader('tickers', 15000, readTickers, loadTickers)
export const trends = overviewReader('trends', 60000, readTrends, async (signal) => {
  const data: Trends = {}
  await Promise.all(
    COINS.map(async (coin) => {
      const values = await loadTrend(coin, signal).catch(() => undefined)
      if (values) data[coin] = values
    }),
  )
  return readTrends(data)
})
