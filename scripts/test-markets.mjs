import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { api } from '../server/api.mjs'
import { createMarketFeed } from '../server/markets.mjs'
import { COINS } from '../src/markets/market.ts'

// Exercise the service and real parsers against a deterministic, public-only venue.
const http = globalThis.fetch
let t = Date.now(),
  prices = 0,
  charts = 0,
  fail = false,
  release
const paused = new Promise((resolve) => {
  release = resolve
})
const origin = 'https://example.test'
const server = createServer(api({ origin, markets: createMarketFeed({ now: () => t }) }))
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/api/stealth/markets/'
async function read(path, status = 200, init = {}) {
  const r = await http(base + path, { ...init, signal: AbortSignal.timeout(2500) })
  assert.equal(r.status, status)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  return r.json()
}
globalThis.fetch = async (url, opts) => {
  const { origin, pathname, searchParams } = new URL(url)
  assert.equal(origin, 'https://fapi.asterdex.com')
  assert.equal(opts.credentials, 'omit')
  assert.equal(opts.referrerPolicy, 'no-referrer')
  if (pathname.endsWith('/premiumIndex'))
    return Response.json(COINS.map((c) => ({ symbol: c + 'USDT', markPrice: '5', time: Date.now() })))
  if (pathname.endsWith('/ticker/24hr')) {
    prices++
    if (fail) return Response.json([])
    return Response.json(
      COINS.map((c) => ({ symbol: c + 'USDT', priceChangePercent: '25', quoteVolume: '12000' })),
    )
  }
  charts++
  assert.ok(pathname.endsWith('/klines'))
  const symbol = searchParams.get('symbol')
  assert.ok(COINS.includes(symbol.slice(0, -4)))
  await paused
  if (symbol === 'SOLUSDT') return new Response(null, { status: 503 })
  return Response.json(
    Array.from({ length: 96 }, (_, i) => ({
      s: symbol,
      i: '15m',
      o: 4,
      h: 6,
      l: 3,
      c: 5,
      v: 1,
      t: Date.now() - (95 - i) * 900000,
    })),
  )
}
try {
  const chartsLoading = Promise.all(Array.from({ length: 20 }, () => read('trends')))
  const clients = await Promise.all(Array.from({ length: 20 }, () => read('tickers')))
  const first = clients[0]
  assert.deepEqual(Object.keys(first.data), COINS)
  assert.deepEqual(first.data.ASTER, { mark: 5, change: 25, volume: 12000 })
  assert.ok(clients.every((c) => c.at === t))
  assert.equal(prices, 1)
  release()
  const [result] = await chartsLoading
  assert.equal(charts, COINS.length)
  assert.equal(result.data.ETH.length, 96)
  assert.equal(result.data.SOL, undefined)
  console.log(
    '20 simultaneous dashboards: 1 metadata read and 5 candle reads. Prices ready while charts stalled. Ticker payload:',
    Buffer.byteLength(JSON.stringify(first)),
    'bytes.',
  )
  t += 4999
  assert.deepEqual(await read('tickers'), first)
  t++
  fail = true
  await read('tickers', 503)
  await read('tickers', 503)
  assert.equal(prices, 2)
  t += 2000
  fail = false
  assert.equal((await read('tickers')).at, t)
  assert.equal(prices, 3)
  await read('tickers?user=other', 404)
  await read('tickers', 403, { headers: { origin: 'https://other.test' } })
  await read('tickers', 404, { method: 'POST' })
  await read('trends')
  assert.equal(charts, COINS.length)
  assert.equal(prices, 3)
  t += 45000
  await read('trends')
  assert.equal(charts, 2 * COINS.length)
} finally {
  release()
  globalThis.fetch = http
  server.close()
}
