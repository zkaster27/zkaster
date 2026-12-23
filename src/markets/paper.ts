import { COINS, LEVERAGE_CAP, type Coin } from './market'

export type Trade = { coin: Coin; side: 'long' | 'short'; margin: number; leverage: number }
export type Position = Trade & { id: string; entry: number; size: number; openedAt: number }

// Illustrative isolated, instantaneous, full market fills. No funding accrual,
// tier discounts, maintenance-margin checks, matching engine or liquidation bot.
// Illustrative simulator taker fee, in basis points.
export const TAKER_BPS = 4.5

// Keep simulated USDC balance changes at six decimals and reject overflow.
function usdc(value: number): number {
  const units = Math.round(value * 1_000_000)
  if (!Number.isSafeInteger(units)) throw new Error('Invalid USDC amount.')
  return units / 1_000_000
}

function validBalance(available: number) {
  if (!Number.isFinite(available) || available < 0) throw new Error('Invalid available balance.')
  return usdc(available)
}

function validate(trade: Trade, price: number) {
  if (!COINS.includes(trade.coin) || !['long', 'short'].includes(trade.side))
    throw new Error('Invalid market or side.')
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price unavailable.')
  if (!Number.isFinite(trade.margin) || trade.margin < 0) throw new Error('Enter a valid margin.')
  const cap = LEVERAGE_CAP[trade.coin]
  if (!Number.isInteger(trade.leverage) || trade.leverage < 1 || trade.leverage > cap) {
    throw new Error('Choose whole-number leverage from 1× to ' + cap + '×.')
  }
}

function fees(notional: number, builderBps: number) {
  if (!Number.isInteger(builderBps * 10) || builderBps < 0 || builderBps > 10) {
    throw new Error('Choose a builder fee from 0 to 10 bps, in tenths of a basis point.')
  }
  return {
    exchangeFee: usdc((notional * TAKER_BPS) / 10_000),
    builderFee: usdc((notional * builderBps) / 10_000),
  }
}

export function previewTrade(trade: Trade, price: number, builderBps = 0) {
  validate(trade, price)
  const margin = usdc(trade.margin)
  const notional = usdc(margin * trade.leverage)
  const size = notional / price
  if (!Number.isFinite(size)) throw new Error('Invalid order size.')
  const cost = fees(notional, builderBps)
  return { notional, size, ...cost, totalCost: usdc(margin + cost.exchangeFee + cost.builderFee) }
}

export function openPosition(
  trade: Trade,
  price: number,
  available: number,
  builderBps = 0,
  identity = { id: crypto.randomUUID(), openedAt: Date.now() },
) {
  const { notional, size, exchangeFee, builderFee, totalCost } = previewTrade(trade, price, builderBps)
  if (notional < 10) throw new Error('Order value must be at least 10 USDC after leverage.')
  const remaining = usdc(validBalance(available) - totalCost)
  if (remaining < 0) throw new Error('Insufficient available USDC for margin and fees.')
  const position: Position = { ...trade, ...identity, margin: usdc(trade.margin), entry: price, size }
  return { position, available: remaining, builderFee, exchangeFee }
}

/** Gross P&L before fees. A paper position can only lose the collateral assigned to it. */
export function pnl(position: Position, mark: number) {
  validate(position, mark)
  if (
    !Number.isFinite(position.entry) ||
    position.entry <= 0 ||
    !Number.isFinite(position.size) ||
    position.size <= 0
  )
    throw new Error('Invalid position.')
  const delta = position.side === 'long' ? mark - position.entry : position.entry - mark
  return usdc(Math.max(-position.margin, position.size * delta))
}

export function closePosition(position: Position, price: number, available: number, builderBps = 0) {
  const gross = pnl(position, price)
  const cost = fees(usdc(position.size * price), builderBps)
  const equity = usdc(position.margin + gross)
  // In a gap through zero, never book fees that no remaining collateral can cover.
  const exchangeFee = Math.min(cost.exchangeFee, equity)
  const builderFee = Math.min(cost.builderFee, usdc(equity - exchangeFee))
  const proceeds = usdc(equity - exchangeFee - builderFee)
  return { pnl: gross, available: usdc(validBalance(available) + proceeds), builderFee, exchangeFee }
}
