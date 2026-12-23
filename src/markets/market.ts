export const COINS = ['BNB', 'ASTER', 'BTC', 'ETH', 'SOL'] as const
export type Coin = (typeof COINS)[number]
export const INTERVALS = ['5m', '15m', '1h', '4h', '1d', '1w'] as const
export type Interval = (typeof INTERVALS)[number]
export const STEP_MS: Record<Interval, number> = {
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
}
const HISTORY = 96
const STALE_MS = 30_000
export const LEVERAGE_CAP: Record<Coin, number> = { BNB: 10, ASTER: 10, BTC: 40, ETH: 25, SOL: 20 }

export type Candle = {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}
export type Level = { price: number; size: number }
export type Market = {
  coin: Coin
  interval: Interval
  status: 'live' | 'sample' | 'stale'
  updatedAt: number | null
  mark: number
  marks: Record<Coin, number>
  /** Percentage points, e.g. 2.1 means +2.1%. Funding is per settlement interval. */
  changes: Record<Coin, number>
  change24h: number
  funding: number
  /** USD notional, including the mark-to-USD conversion for open interest. */
  volume24h: number
  openInterest: number
  sizeDecimals?: number
  maxLeverage: number
  candles: Candle[]
  bids: Level[]
  asks: Level[]
}

// The public API quotes most quantities as decimal strings. Reject blank, infinite
// or malformed inputs rather than silently turning an incomplete response into 0.
function numeric(value: unknown, min = -Infinity): number {
  const n = typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error('Invalid market value')
  return n
}

function positive(value: unknown): number {
  return numeric(value, Number.MIN_VALUE)
}

function row(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid market row')
  return value as Record<string, unknown>
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.length) throw new Error('Missing market data')
  return value
}

export const pair = (coin: Coin) => coin + 'USDT'
export const apiBase = 'https://fapi.asterdex.com/fapi/v3/'
export type MarketDepth = Omit<Market, 'candles' | 'interval'>

export function parseBook(coin: Coin, book: unknown, now: number) {
  const snapshot = row(book)
  const levels = (raw: unknown, direction: number) =>
    list(raw)
      .map((item) => {
        const [p, q] = list(item)
        return { price: positive(p), size: positive(q) }
      })
      .sort((a, b) => direction * (a.price - b.price))
  const bids = levels(snapshot.bids ?? snapshot.b, -1)
  const asks = levels(snapshot.asks ?? snapshot.a, 1)
  const updatedAt = positive(snapshot.T ?? snapshot.E)
  if (
    (snapshot.s !== undefined && snapshot.s !== pair(coin)) ||
    bids[0].price >= asks[0].price ||
    Math.abs(now - updatedAt) > STALE_MS
  )
    throw Error('Invalid or stale Aster order book')
  return { bids, asks, updatedAt }
}

/** Candles for a chart are validated independently of any wallet or order. */
export function parseCandles(history: unknown, coin: Coin, interval: Interval, now: number) {
  const candles = list(history)
    .slice(-HISTORY)
    .map((item) => {
      const c = Array.isArray(item)
        ? {
            t: item[0],
            o: item[1],
            h: item[2],
            l: item[3],
            c: item[4],
            v: item[5],
            s: pair(coin),
            i: interval,
          }
        : row(item)
      const open = positive(c.o),
        high = positive(c.h),
        low = positive(c.l),
        close = positive(c.c)
      if (
        c.s !== pair(coin) ||
        c.i !== interval ||
        high < Math.max(open, close) ||
        low > Math.min(open, close)
      ) {
        throw new Error('Invalid candle')
      }
      return { time: positive(c.t), open, high, low, close, volume: numeric(c.v, 0) }
    })
  const latest = candles.at(-1)
  if (!latest || candles.some((bar, i) => i > 0 && bar.time <= candles[i - 1]!.time)) {
    throw new Error('Invalid candle order')
  }
  if (latest.time > now + STALE_MS || now - latest.time > STEP_MS[interval] + STALE_MS)
    throw new Error('Outdated market snapshot')
  return candles
}

/** Public, read-only data. Never include a wallet, note, position or user ID. */
async function info(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(apiBase + path, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw Error('Aster market data unavailable')
  return response.json()
}

export type Tickers = Record<Coin, { mark: number; change: number; volume: number }>
export type Trends = Partial<Record<Coin, number[]>>
export function readTickers(data: unknown): Tickers {
  const prices = {} as Tickers
  const input = row(data)
  for (const symbol of COINS) {
    const item = row(input[symbol])
    prices[symbol] = {
      mark: positive(item.mark),
      change: numeric(item.change),
      volume: numeric(item.volume, 0),
    }
  }
  return prices
}
export function readTrends(data: unknown): Trends {
  const trends: Trends = {}
  const input = row(data)
  for (const symbol of COINS) {
    if (input[symbol] === undefined) continue
    const values = list(input[symbol])
    if (values.length !== HISTORY) throw Error('Incomplete daily trend')
    trends[symbol] = values.map(positive)
  }
  if (!Object.keys(trends).length) throw Error('Missing daily trends')
  return trends
}
function select(input: unknown, coin: Coin) {
  const matches = list(input)
    .map(row)
    .filter((r) => r.symbol === pair(coin))
  if (matches.length !== 1) throw Error('Missing or ambiguous market')
  return matches[0]
}

export function parseTickers(tickers: unknown, premiums: unknown, now = Date.now()): Tickers {
  const prices = {} as Tickers
  for (const coin of COINS) {
    const ticker = select(tickers, coin),
      premium = select(premiums, coin)
    if (Math.abs(now - positive(premium.time)) > STALE_MS) throw Error('Expired Aster mark')
    prices[coin] = {
      mark: positive(premium.markPrice),
      change: numeric(ticker.priceChangePercent),
      volume: numeric(ticker.quoteVolume, 0),
    }
  }
  return prices
}
async function quotes(signal: AbortSignal) {
  const [daily, premiums] = await Promise.all([info('ticker/24hr', signal), info('premiumIndex', signal)])
  return { prices: parseTickers(daily, premiums), premiums }
}
export async function loadTickers(signal: AbortSignal) {
  return (await quotes(signal)).prices
}
export async function loadTrend(coin: Coin, signal: AbortSignal) {
  const interval = '15m'
  const { candles: bars } = await loadChart(coin, interval, signal)
  if (bars.length !== HISTORY || bars.some((c, i) => i && c.time - bars[i - 1].time !== STEP_MS[interval]))
    throw Error('Incomplete daily trend')
  return bars.map((c) => c.close)
}

export async function contractRules(coin: Coin, signal = AbortSignal.timeout(8000)) {
  const market = select(row(await info('exchangeInfo', signal)).symbols, coin)
  if (
    market.status !== 'TRADING' ||
    market.contractType !== 'PERPETUAL' ||
    market.marginAsset !== 'USDT' ||
    market.baseAsset !== coin
  )
    throw Error('Aster contract unavailable')
  const filters = list(market.filters).map(row)
  const rule = (name: string, key: string) => {
    const v = filters.find((f) => f.filterType === name)?.[key]
    if (typeof v !== 'string' || !/^\d+(\.\d{1,18})?$/.test(v) || !positive(v))
      throw Error('Missing Aster contract rule')
    return v
  }
  const step = rule('LOT_SIZE', 'stepSize')
  return {
    step,
    sizeDecimals: step.split('.')[1]?.replace(/0+$/, '').length ?? 0,
    min: rule('LOT_SIZE', 'minQty'),
    max: rule('LOT_SIZE', 'maxQty'),
    tick: rule('PRICE_FILTER', 'tickSize'),
    floor: rule('PRICE_FILTER', 'minPrice'),
    ceiling: rule('PRICE_FILTER', 'maxPrice'),
    notional: rule('MIN_NOTIONAL', 'notional'),
  }
}

export async function loadDepth(coin: Coin, signal: AbortSignal): Promise<MarketDepth> {
  const symbol = '?symbol=' + pair(coin)
  const [{ prices, premiums }, book, interest, rules] = await Promise.all([
    quotes(signal),
    info('depth' + symbol + '&limit=20', signal),
    info('openInterest' + symbol, signal),
    contractRules(coin, signal),
  ])
  if (row(interest).symbol !== pair(coin)) throw Error('Invalid market')
  const marks = {} as Record<Coin, number>,
    changes = {} as Record<Coin, number>
  for (const c of COINS) {
    marks[c] = prices[c].mark
    changes[c] = prices[c].change
  }
  return {
    coin,
    status: 'live',
    ...parseBook(coin, book, Date.now()),
    marks,
    changes,
    mark: marks[coin],
    change24h: changes[coin],
    volume24h: prices[coin].volume,
    openInterest: marks[coin] * numeric(row(interest).openInterest, 0),
    funding: 100 * numeric(select(premiums, coin).lastFundingRate),
    sizeDecimals: rules.sizeDecimals,
    maxLeverage: LEVERAGE_CAP[coin],
  }
}
export async function loadChart(coin: Coin, interval: Interval, signal: AbortSignal) {
  const history = await info(
    'klines?symbol=' + pair(coin) + '&interval=' + interval + '&limit=' + HISTORY,
    signal,
  )
  const now = Date.now()
  const candles = parseCandles(history, coin, interval, now)
  const expires = Math.min(now + STALE_MS, candles.at(-1)!.time + STEP_MS[interval] + STALE_MS)
  return { coin, interval, candles, expires }
}
export async function loadMarket(coin: Coin, interval: Interval, signal: AbortSignal): Promise<Market> {
  const [depth, chart] = await Promise.all([loadDepth(coin, signal), loadChart(coin, interval, signal)])
  return { ...depth, interval, candles: chart.candles }
}

export function markStale(market: Market): Market {
  return market.status === 'live' ? { ...market, status: 'stale' } : market
}

/** Deterministic illustrative prices for an explicit sample state, never a live quote. */
export function sampleMarket(coin: Coin, interval: Interval, now = Date.now()): Market {
  const marks = { BNB: 450.5, ASTER: 0.52, BTC: 47554, ETH: 1461.5, SOL: 57.871 }
  const changes = { BNB: 0.42, ASTER: 1.38, BTC: 1.39, ETH: 0.7, SOL: -0.08 }
  const mark = marks[coin]
  const step = STEP_MS[interval]
  const time = Math.floor(now / step) * step
  const tick = { BNB: 0.01, ASTER: 0.001, BTC: 1, ETH: 0.1, SOL: 0.001 }[coin]
  let seed = 31 + COINS.indexOf(coin) * 233 + INTERVALS.indexOf(interval)
  function random() {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const spread = mark * Math.min(0.025, 0.004 * Math.sqrt(step / 3_600_000))
  let close = mark
  const candles = Array.from({ length: HISTORY }, (_, i) => {
    const open = close + (random() - 0.54) * spread * 2
    const high = Math.max(open, close) + random() * spread * 0.6
    const low = Math.min(open, close) - random() * spread * 0.6
    const candle = { time: time - i * step, open, high, low, close, volume: (random() * 1e6) / mark }
    close = open
    return candle
  }).reverse()
  const side = (sign: number) =>
    Array.from({ length: 20 }, (_, i) => ({
      price: mark + sign * (i + 1) * tick,
      size: (50 + random() * 2_000) / mark,
    }))
  return {
    coin,
    interval,
    status: 'sample',
    updatedAt: null,
    mark,
    marks,
    maxLeverage: LEVERAGE_CAP[coin],
    bids: side(-1),
    asks: side(1),
    candles,
    changes,
    change24h: changes[coin],
    funding: coin === 'ETH' ? 0.0007 : 0.00125,
    volume24h: {
      BNB: 48_000_000,
      ASTER: 194_023_398,
      BTC: 2_518_640_389,
      ETH: 668_807_571,
      SOL: 150_958_254,
    }[coin],
    openInterest: mark * { BNB: 150_000, ASTER: 18_589_793, BTC: 45_431, ETH: 763_247, SOL: 4_608_631 }[coin],
  }
}
