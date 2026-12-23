import type { Address, EIP1193Provider } from 'viem'
import type { Coin } from '../markets/market'
import { marketAccount } from './orders'
import { request, connected, ensure, fresh, Rejected, pending } from './trading-venue'

type Target = { owner: string; coin: Coin }
export type LeverageState = Readonly<{
  owner: Address
  coin: Coin
  asset: string
  current: number
  maximum: number
  mode: 'cross' | 'isolated'
  position: string
  time: number
}>
export type LeverageReview = LeverageState & Readonly<{ next: number; expiresAt: number }>
export type LeverageResult = { state: 'updated' | 'rejected' | 'unknown' | 'different'; message: string }
const reviews = new WeakMap<LeverageReview, EIP1193Provider>()

export async function readLeverage(
  provider: EIP1193Provider,
  { owner: address, coin }: Target,
): Promise<LeverageState> {
  const { owner, asset, maxLeverage, leverage, marginMode, position, account } = await marketAccount(
    provider,
    { owner: address, coin },
  )
  await connected(provider, owner)
  return Object.freeze({
    owner,
    coin,
    asset,
    current: leverage,
    maximum: maxLeverage,
    mode: marginMode,
    position,
    time: account.time,
  })
}

function unchanged(original: LeverageState, current: LeverageState) {
  ensure(
    original.owner === current.owner &&
      original.coin === current.coin &&
      current.asset === original.asset &&
      current.mode === original.mode &&
      current.position === original.position &&
      current.maximum === original.maximum &&
      current.current === original.current,
    'Market, leverage, position or margin mode changed. Refresh and review again.',
  )
}
export async function reviewLeverage(
  provider: EIP1193Provider,
  shown: LeverageState,
  next: number,
): Promise<LeverageReview> {
  ensure(
    Number.isSafeInteger(next) && next >= 1 && next <= shown.maximum && next !== shown.current,
    'Choose a different whole-number leverage within the market limit.',
  )
  const current = await readLeverage(provider, shown)
  unchanged(shown, current)
  const ticket = Object.freeze({ ...current, next, expiresAt: Date.now() + 60_000 })
  reviews.set(ticket, provider)
  return ticket
}
const uncertain: LeverageResult = {
  state: 'unknown',
  message: 'Update unconfirmed. Check leverage before placing another order. Do not repeat the signature.',
}

export async function checkLeverage(
  provider: EIP1193Provider,
  ticket: LeverageReview,
): Promise<LeverageResult> {
  try {
    const live = await readLeverage(provider, ticket)
    if (live.asset !== ticket.asset || live.mode !== ticket.mode) return uncertain
    if (live.current === ticket.next && live.time >= ticket.time)
      return {
        state: 'updated',
        message: 'Aster reports ' + live.current + '× ' + live.mode + ' for ' + live.coin + '.',
      }
    if (live.time > ticket.expiresAt)
      return {
        state: 'different',
        message:
          'The signing window closed. Aster now reports ' +
          live.current +
          '× ' +
          live.mode +
          ' for ' +
          live.coin +
          '.',
      }
    return uncertain
  } catch {
    return uncertain
  }
}

export async function submitLeverage(
  provider: EIP1193Provider,
  ticket: LeverageReview,
  confirmed: true,
): Promise<LeverageResult> {
  ensure(
    confirmed === true && reviews.get(ticket) === provider,
    'Confirm a fresh leverage review with the same wallet.',
  )
  ensure(!pending.has(ticket.owner), 'Another wallet request is in progress.')
  reviews.delete(ticket)
  pending.add(ticket.owner)
  const recheck = async () => {
    fresh(ticket)
    unchanged(ticket, await readLeverage(provider, ticket))
    fresh(ticket)
  }
  try {
    await recheck()
    try {
      const result = (await request(
        provider,
        ticket.owner,
        'POST leverage',
        { symbol: ticket.asset, leverage: String(ticket.next) },
        undefined,
        ticket.expiresAt,
      )) as { leverage: number; symbol: string }
      if (result.symbol !== ticket.asset || result.leverage !== ticket.next) return uncertain
      return await checkLeverage(provider, ticket)
    } catch (error) {
      return error instanceof Rejected ? { state: 'rejected', message: error.message } : uncertain
    }
  } finally {
    pending.delete(ticket.owner)
  }
}
