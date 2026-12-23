import { afterEach, it, vi, expect } from 'vitest'
import { publicFeed } from '../src/markets/socket'
import { contexts, updateBars } from '../src/markets/stream'
import { COINS } from '../src/markets/market'
let socket: Socket
class Socket {
  readyState = 0
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  send = vi.fn()
  close = vi.fn()
  constructor(public url: string) {
    socket = this
  }
  packet(stream: string, data: object) {
    this.onmessage?.({ data: JSON.stringify({ stream, data: { E: Date.now(), ...data } }) })
  }
}
afterEach(() => vi.unstubAllGlobals())
it('shares public Aster quotes and never publishes an incomplete, stale or mismatched group', () => {
  vi.stubGlobal('WebSocket', Socket)
  const publish = vi.fn(),
    other = vi.fn()
  const leave = contexts(publish),
    stop = contexts(other)
  try {
    expect(socket.url).toBe('wss://fstream.asterdex.com/stream')
    socket.readyState = 1
    socket.onopen?.()
    expect(socket.send).toHaveBeenCalledOnce()
    expect(JSON.parse(socket.send.mock.calls[0][0]).params).toHaveLength(2 * COINS.length)
    for (const coin of COINS) {
      const s = coin + 'USDT'
      socket.packet(s.toLowerCase() + '@markPrice@1s', { s, p: '5' })
      if (coin !== 'BNB') socket.packet(s.toLowerCase() + '@ticker', { s, q: '100', P: '-1' })
    }
    socket.packet('bnbusdt@ticker', { s: 'BTCUSDT', q: '100', P: '0' })
    socket.packet('bnbusdt@ticker', { s: 'BNBUSDT', q: '100', P: '0', E: Date.now() - 45000 })
    expect(publish).not.toHaveBeenCalled()
    socket.packet('bnbusdt@ticker', { s: 'BNBUSDT', q: '100', P: '0' })
    expect(publish.mock.calls[0][0].ASTER.mark).toBe(5)
    expect(other).toHaveBeenCalledOnce()
  } finally {
    leave()
    stop()
  }
  expect(socket.close).toHaveBeenCalledOnce()
})
it('does not process packets once unsubscribed', () => {
  vi.stubGlobal('WebSocket', Socket)
  const fn = vi.fn(),
    stop = publicFeed.listen({ coin: 'BNB', type: 'depth20' }, fn)
  stop()
  socket.packet('bnbusdt@depth20', { s: 'BNBUSDT' })
  expect(fn).not.toHaveBeenCalled()
})
it('rejects missing or regressive candle data', () => {
  const bar = { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 10 }
  expect(updateBars([bar], [{ ...bar, volume: 5 }], 1)).toBeUndefined()
  expect(updateBars([bar], [{ ...bar, time: 3 }], 1)).toBeUndefined()
  expect(updateBars([bar], [{ ...bar, time: 2 }], 1)).toHaveLength(2)
})
