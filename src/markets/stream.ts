import {
  COINS,
  STEP_MS,
  parseBook,
  parseCandles,
  type Tickers,
  type Candle,
  type Coin,
  type Interval,
  type MarketDepth,
  type Trends,
} from './market'
import { publicFeed } from './socket'
import type { LiveRead } from '../live/use-live-read'

function together<T>(
  read: (coin: Coin, receive: (value: T) => void) => () => void,
  emit: (values: Record<Coin, T>, at: number) => void,
) {
  let buffer: Partial<Record<Coin, T>> = {}
  let start = 0
  const stops = COINS.map((coin) =>
    read(coin, (value) => {
      const now = Date.now()
      if (!start || now - start >= 5000) {
        buffer = {}
        start = now
      }
      buffer[coin] = value
      if (COINS.every((c) => buffer[c] !== undefined)) {
        const data = buffer as Record<Coin, T>
        buffer = {}
        const at = start
        start = 0
        emit(data, at)
      }
    }),
  )
  return () => stops.forEach((stop) => stop())
}

export function contexts(emit: (data: Tickers, at: number) => void) {
  return together<Tickers[Coin]>((coin, receive) => {
    let mark = 0,
      at = 0
    const stop = publicFeed.listen({ type: 'markPrice@1s', coin }, (raw) => {
      mark = Number(raw.p)
      at = Number(raw.E)
    })
    const daily = publicFeed.listen({ type: 'ticker', coin }, (raw) => {
      const change = Number(raw.P),
        volume = Number(raw.q)
      if (
        Date.now() - at < 5000 &&
        mark > 0 &&
        volume >= 0 &&
        [mark, change, volume].every(Number.isFinite) &&
        typeof raw.P === 'string' &&
        typeof raw.q === 'string'
      )
        receive({ mark, change, volume })
    })
    return () => {
      stop()
      daily()
    }
  }, emit)
}
function candles(coin: Coin, interval: Interval, receive: (bars: Candle[]) => void) {
  return publicFeed.listen({ type: ('kline_' + interval) as `kline_${Interval}`, coin }, (raw) =>
    receive(parseCandles([raw.k], coin, interval, Date.now())),
  )
}

// A new candle may replace the open bucket or append the very next one.
// Missing buckets require a fresh snapshot, never fill gaps with made-up prices.
export function updateBars(history: Candle[], incoming: Candle[], step: number) {
  let result = history
  for (const bar of incoming) {
    const prev = result.at(-1)!
    if (bar.time < prev.time) continue
    if (bar.time === prev.time) {
      if (bar.volume < prev.volume) continue
      result = [...result.slice(0, -1), bar]
    } else if (bar.time === prev.time + step) result = [...result.slice(-95), bar]
    else return
  }
  if (result !== history) return result
}

export function trendStream(
  current: () => { at: number; data: Trends } | undefined,
  emit: (data: Trends, at: number) => void,
) {
  const step = STEP_MS['15m']
  return together<Candle>(
    (coin, receive) => candles(coin, '15m', (bars) => receive(bars.at(-1)!)),
    (latest, at) => {
      const previous = current()
      if (!previous) return
      const data: Trends = {}
      const bucket = Math.floor(at / step) * step
      const lastBucket = Math.floor(previous.at / step) * step
      if (bucket - lastBucket > step || bucket < lastBucket) return
      for (const coin of COINS) {
        const series = previous.data[coin]
        const bar = latest[coin]
        if (!series || bar.time !== bucket) return
        data[coin] = [...(lastBucket === bucket ? series.slice(0, -1) : series.slice(1)), bar.close]
      }
      emit(data, at)
    },
  )
}

export function chartStream(coin: Coin, interval: Interval): LiveRead<Candle[]>['watch'] {
  return (current, publish) =>
    candles(coin, interval, (bars) => {
      const prev = current()
      if (!prev) return
      const data = updateBars(prev.data, bars, STEP_MS[interval])
      if (!data) return
      const at = Date.now()
      publish({ data, at, expires: Math.min(at, data.at(-1)!.time + STEP_MS[interval]) + 30000 })
    })
}

export function depthStream(coin: Coin): LiveRead<MarketDepth>['watch'] {
  return (current, publish) => {
    let mark = 0,
      funding = 0,
      at = 0
    const stop = publicFeed.listen({ type: 'markPrice@1s', coin }, (raw) => {
      if (typeof raw.p !== 'string' || typeof raw.r !== 'string' || !raw.r) return
      mark = Number(raw.p)
      funding = Number(raw.r) * 100
      at = Number(raw.E)
    })
    const book = publicFeed.listen({ type: 'depth20', coin }, (raw) => {
      const snapshot = current()
      if (!snapshot || Date.now() - at > 5000 || !(mark > 0) || ![mark, funding].every(Number.isFinite))
        return
      const next = parseBook(coin, raw, Date.now())
      if (next.updatedAt <= snapshot.at) return
      // Periodic REST snapshots also refresh volume, open interest and contract rules.
      const expires = Math.min(snapshot.expires, next.updatedAt + 30000)
      if (expires - Date.now() < 12000) return
      publish({
        data: { ...snapshot.data, ...next, mark, funding, marks: { ...snapshot.data.marks, [coin]: mark } },
        at: next.updatedAt,
        expires,
      })
    })
    return () => {
      stop()
      book()
    }
  }
}
