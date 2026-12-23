import { isAddress, zeroAddress, getAddress, formatUnits, parseUnits, type EIP1193Provider } from 'viem'
import { request } from './trading-venue'
import { pair, COINS, type Coin } from '../markets/market'

export function validTradingAddress(value: string) {
  return isAddress(value) && value.toLowerCase() !== zeroAddress
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Account details unavailable.')
}
function row(input: unknown) {
  check(input && typeof input === 'object' && !Array.isArray(input))
  return input as Record<string, unknown>
}
function list(input: unknown) {
  check(Array.isArray(input))
  return input.map(row)
}
// Keep decimal strings intact, including sub-cent prices and small partial fills.
function amount(input: unknown, signed = false) {
  check(typeof input === 'string' && /^-?(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(input))
  check(signed || !input.startsWith('-'))
  return input.includes('.') ? input.replace(/0+$/, '').replace(/\.$/, '') : input
}
function side(value: unknown) {
  check(value === 'BUY' || value === 'SELL')
  return value === 'BUY' ? 'Buy' : 'Sell'
}
function timestamp(value: unknown, now: number) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now + 30_000)
  return value
}

function symbol(value: unknown) {
  check(typeof value === 'string' && /^[\p{L}\p{N}_-]{1,40}USDT$/u.test(value))
  return value.slice(0, -4)
}
function orders(input: unknown, now: number) {
  return list(input)
    .map((item) => {
      const remaining = parseUnits(amount(item.origQty), 18) - parseUnits(amount(item.executedQty), 18)
      check(
        remaining > 0n &&
          typeof item.orderId === 'string' &&
          /^[1-9]\d{0,19}$/.test(item.orderId) &&
          typeof item.type === 'string' &&
          typeof item.reduceOnly === 'boolean',
      )
      return {
        coin: symbol(item.symbol),
        side: side(item.side),
        oid: item.orderId,
        kind: item.type === 'LIMIT' ? 'Limit' : item.type,
        remaining: formatUnits(remaining, 18),
        price: amount(item.price),
        trigger: Number(item.stopPrice) > 0 ? amount(item.stopPrice) : undefined,
        reduceOnly: item.reduceOnly,
        time: timestamp(item.time, now),
      }
    })
    .sort((a, b) => b.time - a.time)
}
function fills(input: unknown, now: number) {
  return list(input)
    .map((item) => ({
      coin: symbol(item.symbol),
      side: side(item.side),
      size: amount(item.qty),
      price: amount(item.price),
      time: timestamp(item.time, now),
      fee: amount(item.commission, true),
      feeToken: typeof item.commissionAsset === 'string' ? item.commissionAsset : undefined,
    }))
    .sort((a, b) => b.time - a.time)
    .slice(0, 10)
}
function optional<T>(parse: () => T) {
  try {
    return parse()
  } catch {
    return undefined
  }
}
export function parseAccount(
  user: string,
  coin: Coin,
  responses: { state: unknown; active: unknown; orders?: unknown; fills?: unknown },
  now = Date.now(),
) {
  check(validTradingAddress(user) && COINS.includes(coin))
  const state = row(responses.state),
    risks = list(responses.active)
  const positions = risks
    .filter((p) => amount(p.positionAmt, true) !== '0')
    .map((p) => {
      const size = amount(p.positionAmt, true)
      return {
        coin: symbol(p.symbol),
        side: size.startsWith('-') ? 'Short' : 'Long',
        size: size.replace(/^-/, ''),
        entry: amount(p.entryPrice),
        liquidation: Number(p.liquidationPrice) > 0 ? amount(p.liquidationPrice) : null,
        pnl: amount(p.unRealizedProfit, true),
      }
    })
  const active = risks.find((p) => p.symbol === pair(coin) && p.positionSide === 'BOTH')
  const available = amount(state.availableBalance, true)
  const margin = available.startsWith('-') ? '0' : available
  const bnb = optional(() =>
    amount(list(state.assets).find((asset) => asset.asset === 'BNB')?.walletBalance, true),
  )
  return {
    coin,
    time: now,
    bnb,
    canTrade: state.canTrade === true,
    leverage: optional(() => {
      const value = Number(active?.leverage),
        mode = active?.marginType
      check(Number.isInteger(value) && value > 0 && (mode === 'cross' || mode === 'isolated'))
      return { value, mode: mode as 'cross' | 'isolated' }
    }),
    long: margin,
    short: margin,
    equity: amount(state.totalMarginBalance, true),
    used: amount(state.totalInitialMargin),
    maintenance: amount(state.totalMaintMargin),
    positions,
    orders: optional(() => orders(responses.orders, now)),
    fills: optional(() => fills(responses.fills, now)),
  }
}
export type TradingSnapshot = ReturnType<typeof parseAccount>
// Zero available margin alone can also mean a trader is fully invested.
export function emptyPerps(data: TradingSnapshot) {
  return (
    (!data.bnb || data.bnb === '0') &&
    data.long === '0' &&
    data.short === '0' &&
    data.used === '0' &&
    data.equity === '0' &&
    data.positions.length === 0 &&
    data.orders?.length === 0
  )
}

export async function loadAccount(
  address: string,
  coin: Coin,
  signal: AbortSignal,
  provider: EIP1193Provider,
  mode: 'full' | 'balances' = 'full',
) {
  const owner = getAddress(address),
    symbol = pair(coin),
    at = Date.now()
  const [state, active, orders, fills] = await Promise.all([
    request(provider, owner, 'GET account', {}, signal),
    mode === 'full' ? request(provider, owner, 'GET positionRisk', {}, signal) : [],
    mode === 'full'
      ? request(provider, owner, 'GET openOrders', { symbol }, signal).catch(() => undefined)
      : undefined,
    mode === 'full'
      ? request(provider, owner, 'GET userTrades', { symbol, limit: '10' }, signal).catch(() => undefined)
      : undefined,
  ])
  signal.throwIfAborted()
  check(Date.now() - at < 30000)
  return parseAccount(owner, coin, { state, active, orders, fills }, at)
}
