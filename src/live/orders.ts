import { connected, ensure, fresh, pending, Rejected, request } from './trading-venue'
import { contractRules, pair, COINS, LEVERAGE_CAP, type Coin } from '../markets/market'
import { loadAccount, validTradingAddress } from './account'
import {
  bytesToHex,
  formatUnits,
  getAddress,
  parseUnits,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem'
type Provider = EIP1193Provider
type Target = { owner: string; coin: Coin }
export type OrderInput = Target & {
  side: 'buy' | 'sell'
  size: string
  price: string
  reduceOnly: boolean
  tif?: 'Gtc' | 'Ioc'
}
export type CancelInput = Target & { oid: string }
export type OrderTicket = Readonly<
  OrderInput & {
    owner: Address
    notional: string
    position: string
    available: string
    leverage: number
    marginMode: 'cross' | 'isolated'
    expiresAt: number
  } & ({ kind: 'order'; cloid: Hex; oid?: never } | { kind: 'cancel'; oid: string; cloid?: never })
>
export type OrderResult = {
  state: 'filled' | 'partial' | 'unfilled' | 'open' | 'cancelled' | 'rejected' | 'unknown'
  message: string
  oid?: string
  cloid?: string
  filled?: string
  remaining?: string
  avgPrice?: string
}

export { orderError } from './trading-venue'

// Validate before converting. parseUnits can round a value with excess decimals.
const units = (value: string) => parseUnits(value, 18)
const scale = 10n ** 18n
function decimal(value: string, field = 'Value') {
  ensure(
    typeof value === 'string' && /^(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(value),
    `${field} must be a plain decimal number.`,
  )
  return formatUnits(units(value), 18)
}
function positive(value: string, field: string) {
  const result = decimal(value, field)
  ensure(result !== '0', `${field} must be positive.`)
  return result
}
function terms(input: OrderInput) {
  const { side, reduceOnly, tif = 'Gtc' } = input
  ensure(tif === 'Gtc' || tif === 'Ioc', 'Choose a supported time in force.')
  ensure(
    (side === 'buy' || side === 'sell') && typeof reduceOnly === 'boolean',
    'Choose a side and order type.',
  )
  const size = positive(input.size, 'Size')
  const price = positive(input.price, 'Limit price')
  return { side, reduceOnly, size, price, tif, notional: formatUnits(units(size) * units(price), 36) }
}

export async function marketAccount(provider: Provider, { owner: address, coin }: Target) {
  ensure(validTradingAddress(address) && COINS.includes(coin))
  const owner = getAddress(address),
    asset = pair(coin)
  const [account, mode, tiers] = await Promise.all([
    loadAccount(owner, coin, AbortSignal.timeout(9000), provider),
    request(provider, owner, 'GET positionSide/dual') as Promise<{ dualSidePosition: boolean }>,
    request(provider, owner, 'GET leverageBrackets', { symbol: asset }),
  ])
  ensure(account.canTrade, 'Trading is unavailable on this Aster account.')
  ensure(mode.dualSidePosition === false && account.leverage, 'Select one-way mode on Aster before trading.')
  const tier = (Array.isArray(tiers) ? tiers.find((t) => t.symbol === asset) : tiers) as {
    symbol: string
    brackets: { initialLeverage: number }[]
  }
  ensure(tier?.symbol === asset && Number.isInteger(tier.brackets?.[0]?.initialLeverage))
  const maxLeverage = Math.min(LEVERAGE_CAP[coin], tier.brackets[0].initialLeverage)
  const current = account.positions.filter((p) => p.coin === coin)
  ensure(current.length <= 1)
  const p = current[0],
    position = p ? (p.side === 'Short' ? '-' : '') + p.size : '0'
  return {
    owner,
    coin,
    asset,
    maxLeverage,
    leverage: account.leverage.value,
    marginMode: account.leverage.mode,
    position,
    account,
  }
}

const reviews = new WeakMap<OrderTicket, Provider>()
const submitted = new WeakMap<OrderTicket, Provider>()
async function review(provider: Provider, input: OrderInput | CancelInput): Promise<OrderTicket> {
  const { coin } = input
  const [{ owner, account, position, marginMode, leverage }, rules] = await Promise.all([
    marketAccount(provider, input),
    contractRules(coin),
  ])
  const base = {
    coin,
    owner,
    position,
    marginMode,
    leverage,
    available: account.long,
    expiresAt: Date.now() + 60000,
  }
  if ('oid' in input) {
    const order = account.orders?.find(
      (o) => o.oid === input.oid && o.coin === coin && o.kind === 'Limit' && !o.trigger,
    )
    ensure(order, 'The open limit order changed or was filled.')
    return {
      ...base,
      kind: 'cancel',
      oid: order.oid,
      ...terms({
        owner,
        coin,
        side: order.side === 'Buy' ? 'buy' : 'sell',
        size: order.remaining,
        price: order.price,
        reduceOnly: order.reduceOnly,
      }),
    }
  }
  const values = terms(input)
  const qty = units(values.size),
    px = units(values.price),
    pos = units(position)
  ensure(
    qty >= units(rules.min) && qty <= units(rules.max) && qty % units(rules.step) === 0n,
    'Use multiples of ' + rules.step + ' ' + coin + ' within the Aster order limits.',
  )
  ensure(
    px >= units(rules.floor) && px <= units(rules.ceiling) && px % units(rules.tick) === 0n,
    'Price must follow the ' + rules.tick + ' USDT tick.',
  )
  if (input.reduceOnly) {
    ensure(
      input.side === 'buy' ? pos <= -qty : pos >= qty,
      'Reduce-only size must fit the opposing position.',
    )
  } else {
    ensure(qty * px >= units(rules.notional) * scale, 'Minimum order value is ' + rules.notional + ' USDT.')
    const closing = input.side === 'buy' ? (pos < 0n ? -pos : 0n) : pos > 0n ? pos : 0n
    ensure(
      (qty - closing) * px <= units(account.long) * BigInt(leverage) * scale,
      'Insufficient available margin.',
    )
  }
  return { ...base, ...values, kind: 'order', cloid: bytesToHex(crypto.getRandomValues(new Uint8Array(16))) }
}
async function prepare(provider: Provider, input: OrderInput | CancelInput) {
  const ticket = Object.freeze(await review(provider, input))
  reviews.set(ticket, provider)
  return ticket
}
export const reviewOrder = (provider: Provider, input: OrderInput) => prepare(provider, input)
export const reviewCancel = (provider: Provider, input: CancelInput) => prepare(provider, input)

const unknown: OrderResult = {
  state: 'unknown',
  message: 'Aster has not confirmed this request. Check order status before trying again.',
}
function result(ticket: OrderTicket, response: unknown): OrderResult {
  const r = response as Record<string, unknown>
  if (
    r.symbol !== pair(ticket.coin) ||
    r.side !== ticket.side.toUpperCase() ||
    typeof r.orderId !== 'string' ||
    (ticket.kind === 'cancel' ? r.orderId !== ticket.oid : r.clientOrderId !== ticket.cloid)
  )
    return unknown
  const filled = decimal(String(r.executedQty)),
    total = decimal(String(r.origQty))
  if (units(filled) > units(total) || (ticket.kind === 'order' && total !== ticket.size)) return unknown
  const remaining = formatUnits(units(total) - units(filled), 18)
  const states: Record<string, OrderResult['state']> = {
    NEW: 'open',
    PARTIALLY_FILLED: 'partial',
    FILLED: 'filled',
    CANCELED: 'cancelled',
    REJECTED: 'rejected',
    EXPIRED: filled === '0' ? 'unfilled' : 'partial',
  }
  const state = states[String(r.status)] ?? 'unknown'
  return {
    state,
    oid: r.orderId,
    cloid: ticket.cloid,
    filled,
    remaining,
    avgPrice: Number(r.avgPrice) > 0 ? decimal(String(r.avgPrice)) : undefined,
    message:
      state === 'unknown'
        ? unknown.message
        : 'Aster reported ' + String(r.status).toLowerCase().replaceAll('_', ' ') + '.',
  }
}
export async function checkOrder(ticket: OrderTicket): Promise<OrderResult> {
  const provider = submitted.get(ticket)
  ensure(provider, 'No submission for this review.')
  try {
    const reply = await request(provider, ticket.owner, 'GET order', {
      symbol: pair(ticket.coin),
      ...(ticket.kind === 'order' ? { origClientOrderId: ticket.cloid } : { orderId: ticket.oid }),
    })
    return result(ticket, reply)
  } catch {
    return unknown
  }
}
export async function submitOrder(
  provider: Provider,
  ticket: OrderTicket,
  confirmed: true,
): Promise<OrderResult> {
  ensure(confirmed === true && reviews.get(ticket) === provider, 'Confirm a new review on the same device.')
  ensure(!pending.has(ticket.owner), 'Another request is pending.')
  reviews.delete(ticket)
  pending.add(ticket.owner)
  try {
    fresh(ticket)
    const updated = await review(provider, ticket)
    ensure(
      updated.kind === ticket.kind &&
        updated.owner === ticket.owner &&
        updated.size === ticket.size &&
        updated.price === ticket.price &&
        updated.side === ticket.side &&
        updated.reduceOnly === ticket.reduceOnly &&
        updated.position === ticket.position &&
        updated.marginMode === ticket.marginMode &&
        updated.leverage === ticket.leverage,
      'Order, margin settings or position changed. Review again.',
    )
    await connected(provider, ticket.owner)
    fresh(ticket)
    const symbol = pair(ticket.coin)
    submitted.set(ticket, provider)
    try {
      const reply =
        ticket.kind === 'order'
          ? await request(
              provider,
              ticket.owner,
              'POST order',
              {
                symbol,
                type: 'LIMIT',
                positionSide: 'BOTH',
                side: ticket.side.toUpperCase(),
                timeInForce: ticket.tif === 'Ioc' ? 'IOC' : 'GTC',
                quantity: ticket.size,
                price: ticket.price,
                reduceOnly: String(ticket.reduceOnly),
                newClientOrderId: ticket.cloid,
              },
              undefined,
              ticket.expiresAt,
            )
          : await request(
              provider,
              ticket.owner,
              'DELETE order',
              { symbol, orderId: ticket.oid },
              undefined,
              ticket.expiresAt,
            )
      return result(ticket, reply)
    } catch (error) {
      return error instanceof Rejected ? { state: 'rejected', message: error.message } : unknown
    }
  } finally {
    pending.delete(ticket.owner)
  }
}
