import { COINS, loadTickers, loadTrend } from '../src/markets/market.ts'

// Only these fixed public reads can be shared. The browser still requests fresh
// instrument rules, depth and private account data directly from the venue.
export function createMarketFeed({ prices = loadTickers, trend = loadTrend, now = Date.now } = {}) {
  function snapshot(lifetime, read) {
    let result,
      pending,
      retryAt = 0
    return () => {
      const at = now()
      if (result && at >= result.at && at - result.at < lifetime) return result
      if (pending) return pending
      if (at < retryAt) throw Error('Market data unavailable.')
      // A disconnected browser must not cancel another browser's request.
      pending = Promise.resolve()
        .then(() => read(AbortSignal.timeout(3500)))
        .then((data) => {
          result = { at, data }
          return result
        })
        .catch((error) => {
          retryAt = now() + 2000
          throw error
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    }
  }
  return {
    tickers: snapshot(5000, prices),
    trends: snapshot(45000, async (signal) => {
      const rows = await Promise.allSettled(COINS.map((coin) => trend(coin, signal)))
      const data = {}
      rows.forEach((item, i) => {
        if (item.status === 'fulfilled') data[COINS[i]] = item.value
      })
      if (!Object.keys(data).length) throw Error('Charts unavailable.')
      return data
    }),
  }
}
