import { describe, expect, it, vi } from 'vitest'
import {
  COINS,
  INTERVALS,
  markStale,
  parseBook,
  parseCandles,
  sampleMarket,
  parseTickers,
  loadTrend,
} from '../src/markets/market'
import { closePosition, openPosition, pnl, previewTrade, type Trade } from '../src/markets/paper'

const now = 1_800_000_000_000
const daily = COINS.map((coin) => ({
  symbol: coin + 'USDT',
  priceChangePercent: '-1.5',
  quoteVolume: '1500',
}))
const premiums = COINS.map((coin) => ({ symbol: coin + 'USDT', markPrice: '5', time: now }))
describe('Aster USDT perpetuals', () => {
  it('matches by symbol and rejects missing, duplicate or stale marks', () => {
    expect(parseTickers(daily, [...premiums].reverse(), now).BNB).toEqual({
      mark: 5,
      volume: 1500,
      change: -1.5,
    })
    expect(() => parseTickers(daily, premiums.slice(1), now)).toThrow()
    expect(() => parseTickers(daily, [...premiums, ...premiums], now)).toThrow()
    expect(() => parseTickers(daily, premiums, now + 31000)).toThrow()
  })
  it('rejects stale, crossed and misrouted depth and malformed candles', () => {
    const book = { s: 'BNBUSDT', T: now, bids: [['3', '2']], asks: [['4', '1']] }
    expect(parseBook('BNB', book, now).bids[0]).toEqual({ price: 3, size: 2 })
    expect(() => parseBook('BNB', book, now + 31000)).toThrow()
    expect(() => parseBook('BTC', book, now)).toThrow()
    expect(() => parseBook('BNB', { ...book, asks: book.bids }, now)).toThrow()
    expect(() => parseCandles([[now, 3, 2, 1, 3, 4]], 'BNB', '1h', now)).toThrow()
  })
  it('fetches only anonymous, consecutive bars for the selected USDT market', async () => {
    const bars = Array.from({ length: 96 }, (_, i) => [
      Date.now() - (95 - i) * 900000,
      '1',
      '2',
      '1',
      '2',
      '100',
    ])
    const fetch = vi.fn(async () => Response.json(bars))
    vi.stubGlobal('fetch', fetch)
    try {
      expect(await loadTrend('ASTER', new AbortController().signal)).toHaveLength(96)
      expect(fetch).toHaveBeenCalledWith(
        'https://fapi.asterdex.com/fapi/v3/klines?symbol=ASTERUSDT&interval=15m&limit=96',
        expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }),
      )
      bars.splice(5, 1)
      await expect(loadTrend('ASTER', new AbortController().signal)).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('keeps offline examples distinctly labeled on every market and interval', () => {
    for (const coin of COINS)
      for (const interval of INTERVALS) {
        const sample = sampleMarket(coin, interval, now)
        expect(markStale(sample)).toMatchObject({ status: 'sample', updatedAt: null, coin, interval })
        expect(sample.candles).toHaveLength(96)
        expect(sample.changes[coin]).toEqual(sample.change24h)
        expect(sample.candles.at(-1)?.close).toBe(sample.mark)
        expect(sample.bids[0]!.price).toBeLessThan(sample.asks[0]!.price)
        expect(sample.candles.every((c) => c.low > 0 && c.low <= c.open && c.high >= c.close)).toBe(true)
      }
  })
})

const trade: Trade = { coin: 'ASTER', side: 'long', leverage: 5, margin: 100 }
describe('paper perps', () => {
  it('reserves margin and charges both fees on notional at entry and at exit', () => {
    expect(previewTrade(trade, 50, 1)).toEqual({
      size: 10,
      notional: 500,
      builderFee: 0.05,
      exchangeFee: 0.225,
      totalCost: 100.275,
    })
    const { position, available } = openPosition(trade, 50, 200, 1)
    expect(available).toBe(99.725)
    expect(pnl(position, 52)).toBe(20)
    expect(closePosition(position, 52, available, 1)).toEqual({
      pnl: 20,
      available: 219.439,
      builderFee: 0.052,
      exchangeFee: 0.234,
    })
  })

  it('handles short profits and caps losses at the isolated margin', () => {
    const { position, available } = openPosition({ ...trade, side: 'short' }, 50, 200)
    expect(pnl(position, 48)).toBe(20)
    expect(pnl(position, 52)).toBe(-20)
    expect(closePosition(position, 100, available, 10)).toEqual({
      pnl: -100,
      available,
      builderFee: 0,
      exchangeFee: 0,
    })
  })

  it('guards fees, balances, leverage, price, and minimum order value', () => {
    expect(previewTrade({ ...trade, margin: 0 }, 50).totalCost).toBe(0)
    expect(openPosition(trade, 50, 100.225).available).toBe(0)
    expect(() => openPosition(trade, 50, 100)).toThrow(/Insufficient/)
    expect(() => openPosition({ ...trade, margin: 1 }, 50, 200)).toThrow(/10 USDC/)
    expect(() => openPosition({ ...trade, leverage: 11 }, 50, 200)).toThrow(/leverage/)
    expect(() => openPosition(trade, 0, 200)).toThrow()
    expect(() => openPosition(trade, 50, NaN)).toThrow()
    for (const fee of [-1, 0.05, 10.1, Infinity]) expect(() => previewTrade(trade, 50, fee)).toThrow()
  })
})
