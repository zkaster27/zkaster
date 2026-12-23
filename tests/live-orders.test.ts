import { afterEach, describe, it, expect, vi } from 'vitest'
import { recoverTypedDataAddress, type Hex, type EIP1193Provider } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { devices } from '../src/live/device'
import { typedMessage } from '../src/live/trading-venue'
import { reviewOrder, submitOrder, reviewCancel, checkOrder } from '../src/live/orders'
import { readLeverage, reviewLeverage, submitLeverage } from '../src/live/leverage'
import { boundedPrice } from '../src/live/market-limit'

const owner = privateKeyToAccount(generatePrivateKey()).address
const input = { owner, coin: 'BNB', side: 'buy', size: '0.2', price: '450', reduceOnly: false } as const
const oid = '1234567890123456789'
const order = {
  symbol: 'BNBUSDT',
  orderId: oid,
  side: 'BUY',
  price: '450',
  origQty: '0.2',
  executedQty: '0',
  reduceOnly: false,
  type: 'LIMIT',
  time: Date.now(),
  status: 'NEW',
}
const rules = {
  symbol: 'BNBUSDT',
  baseAsset: 'BNB',
  marginAsset: 'USDT',
  contractType: 'PERPETUAL',
  status: 'TRADING',
  filters: [
    { filterType: 'LOT_SIZE', minQty: '0.01', stepSize: '0.01', maxQty: '500' },
    { filterType: 'PRICE_FILTER', minPrice: '0.010', tickSize: '0.010', maxPrice: '10000' },
    { filterType: 'MIN_NOTIONAL', notional: '5' },
  ],
}
function fixture() {
  const agent = privateKeyToAccount(generatePrivateKey())
  const state = {
    positionAmt: '0',
    leverage: '5',
    hedge: false,
    timeout: false,
    user: owner,
    clientOrderId: '',
  }
  const writes: Record<string, string>[] = []
  const provider = { request: async () => [state.user] } as unknown as EIP1193Provider
  devices.set(provider, {
    owner,
    address: agent.address,
    until: Date.now() + 86400000,
    sign: (data) => agent.signTypedData(data),
  })
  const nonces = new Set<string>()
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const u = new URL(url)
    expect(u.origin).toBe('https://fapi.asterdex.com')
    if (u.pathname.endsWith('/exchangeInfo')) return Response.json({ symbols: [rules] })
    const params = new URLSearchParams((options.body as URLSearchParams) ?? u.searchParams)
    const signature = params.get('signature') as Hex
    params.delete('signature')
    expect(await recoverTypedDataAddress({ ...typedMessage(params.toString(), 1666), signature })).toBe(
      agent.address,
    )
    const p = Object.fromEntries(params)
    expect(p.user).toBe(owner)
    expect(p.signer).toBe(agent.address)
    expect(nonces.has(p.nonce)).toBe(false)
    nonces.add(p.nonce)
    const route = options.method + ' ' + u.pathname.split('/v3/')[1]
    if (options.method !== 'GET') writes.push({ ...p, route })
    switch (route) {
      case 'GET account':
        return Response.json({
          availableBalance: '100',
          totalMarginBalance: '100',
          totalInitialMargin: '0',
          totalMaintMargin: '0',
          canTrade: true,
        })
      case 'GET positionRisk':
        return Response.json([
          {
            symbol: 'BNBUSDT',
            marginType: 'cross',
            leverage: state.leverage,
            positionSide: 'BOTH',
            positionAmt: state.positionAmt,
            entryPrice: '450',
            unRealizedProfit: '0',
          },
        ])
      case 'GET openOrders':
        return new Response(JSON.stringify([order]).replace('"' + oid + '"', oid))
      case 'GET userTrades':
        return Response.json([])
      case 'GET positionSide/dual':
        return Response.json({ dualSidePosition: state.hedge })
      case 'GET leverageBrackets':
        return Response.json({ symbol: 'BNBUSDT', brackets: [{ initialLeverage: 20 }] })
      case 'POST leverage':
        state.leverage = p.leverage
        return Response.json({ symbol: p.symbol, leverage: Number(p.leverage) })
      case 'POST order':
        state.clientOrderId = p.newClientOrderId
        if (state.timeout) throw Error('connection lost')
        return Response.json({ ...order, clientOrderId: p.newClientOrderId })
      case 'GET order':
        expect(p.origClientOrderId).toBe(state.clientOrderId)
        return Response.json({
          ...order,
          clientOrderId: state.clientOrderId,
          status: 'FILLED',
          executedQty: '0.2',
          avgPrice: '450',
        })
      case 'DELETE order':
        return Response.json({ ...order, status: 'CANCELED' })
      default:
        throw Error('unexpected ' + route)
    }
  })
  return { provider, writes, state }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('Aster signed orders', () => {
  it('signs exactly one reviewed limit order and verifies the fill by client ID', async () => {
    const { provider, writes } = fixture()
    const ticket = await reviewOrder(provider, input)
    expect(writes).toHaveLength(0)
    expect((await submitOrder(provider, ticket, true)).state).toBe('open')
    expect(writes[0]).toMatchObject({
      symbol: 'BNBUSDT',
      route: 'POST order',
      type: 'LIMIT',
      side: 'BUY',
      price: '450',
      timeInForce: 'GTC',
      positionSide: 'BOTH',
      newClientOrderId: ticket.cloid,
      quantity: '0.2',
      reduceOnly: 'false',
    })
    await expect(submitOrder(provider, ticket, true)).rejects.toThrow()
    expect(await checkOrder(ticket)).toMatchObject({ state: 'filled', filled: '0.2', remaining: '0' })
    expect(writes).toHaveLength(1)
  })
  it('preserves large cancellation IDs and rejects stale cancellations', async () => {
    const { provider, writes } = fixture()
    await expect(reviewCancel(provider, { ...input, oid: '123' })).rejects.toThrow()
    const ticket = await reviewCancel(provider, { owner, coin: 'BNB', oid })
    expect((await submitOrder(provider, ticket, true)).state).toBe('cancelled')
    expect(writes[0]).toMatchObject({ route: 'DELETE order', orderId: oid })
  })
  it('refuses off-grid values, excess exposure, false reductions and hedge mode', async () => {
    const { provider, writes, state } = fixture()
    for (const patch of [
      { size: '0.019' },
      { size: '0.01' },
      { price: '450.001' },
      { size: '2' },
      { size: '1e-3' },
      { reduceOnly: true },
    ]) {
      await expect(reviewOrder(provider, { ...input, ...patch })).rejects.toThrow()
    }
    state.hedge = true
    await expect(reviewOrder(provider, input)).rejects.toThrow(/one-way/)
    expect(writes).toHaveLength(0)
  })
  it('requires unchanged position, wallet and original unexpired review', async () => {
    const { provider, writes, state } = fixture()
    const ticket = await reviewOrder(provider, input)
    await expect(submitOrder(provider, { ...ticket, price: '460' }, true)).rejects.toThrow()
    state.positionAmt = '1'
    await expect(submitOrder(provider, ticket, true)).rejects.toThrow()
    const next = await reviewOrder(provider, input)
    state.user = privateKeyToAccount(generatePrivateKey()).address
    await expect(submitOrder(provider, next, true)).rejects.toThrow()
    state.user = owner
    const last = await reviewOrder(provider, input)
    vi.useFakeTimers()
    vi.advanceTimersByTime(61000)
    await expect(submitOrder(provider, last, true)).rejects.toThrow(/expired/)
    expect(writes).toHaveLength(0)
  })
  it('does not retry a timed-out IOC and reconciles by ID', async () => {
    const { provider, writes, state } = fixture()
    state.timeout = true
    const ticket = await reviewOrder(provider, { ...input, tif: 'Ioc' })
    expect((await submitOrder(provider, ticket, true)).state).toBe('unknown')
    expect((await checkOrder(ticket)).state).toBe('filled')
    expect(writes).toHaveLength(1)
    expect(writes[0].timeInForce).toBe('IOC')
  })
  it('updates leverage after fresh review and verifies the venue readback', async () => {
    const { provider, writes } = fixture()
    const live = await readLeverage(provider, input)
    await expect(reviewLeverage(provider, live, 21)).rejects.toThrow()
    const ticket = await reviewLeverage(provider, live, 6)
    expect((await submitLeverage(provider, ticket, true)).state).toBe('updated')
    expect(writes[0]).toMatchObject({ route: 'POST leverage', leverage: '6', symbol: 'BNBUSDT' })
    await expect(submitLeverage(provider, ticket, true)).rejects.toThrow()
  })
  it.each([
    [450.12, '0.01'],
    [72125, '0.5'],
    [0.1324, '0.0001'],
  ] as const)('bounds IOC for %s', (best, tick) => {
    expect(Number(boundedPrice(best, 'buy', tick))).toBeLessThanOrEqual(best * 1.005 + 1e-10)
    expect(Number(boundedPrice(best, 'sell', tick))).toBeGreaterThanOrEqual(best * 0.995 - 1e-10)
  })
})
