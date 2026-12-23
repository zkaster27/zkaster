import { formatUnits, parseUnits } from 'viem'
import { loadDepth, contractRules, type Coin } from '../markets/market'
import { ensure } from './trading-venue'

// Round toward the book so tick alignment cannot increase the 0.5% bound.
export function boundedPrice(best: number, side: 'buy' | 'sell', tick: string) {
  ensure(Number.isFinite(best) && best > 0)
  const px = parseUnits(String(best), 18),
    step = parseUnits(tick, 18)
  ensure(step > 0n && px % step === 0n)
  const limit =
    side === 'buy' ? (px * 1005n) / (step * 1000n) : (px * 995n + step * 1000n - 1n) / (step * 1000n)
  return formatUnits(limit * step, 18)
}
export async function marketLimit(coin: Coin, side: 'buy' | 'sell') {
  const [book, rules] = await Promise.all([loadDepth(coin, AbortSignal.timeout(9000)), contractRules(coin)])
  ensure(book.updatedAt && Math.abs(Date.now() - book.updatedAt) < 10000, 'No recent order book. Try again.')
  return boundedPrice((side === 'buy' ? book.asks : book.bids)[0].price, side, rules.tick)
}
