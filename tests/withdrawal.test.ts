import { afterEach, expect, it, vi } from 'vitest'
import { recoverTypedDataAddress, type Hex } from 'viem'
import { ownerOf } from '../src/account/identity'
import { openWithdrawals, withdrawalAction } from '../src/live/withdrawal'

afterEach(() => {
  vi.unstubAllGlobals()
})

async function fixture() {
  const seed = crypto.getRandomValues(new Uint8Array(64)),
    owner = ownerOf(seed)
  const controller = new AbortController()
  const state = { fee: 0.00023, sent: 0, timeout: false }
  const json = Response.json.bind(Response)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.ipify.org/')) return json({ ip: '192.0.2.1' })
    if (url.includes('withdraw/assets'))
      return json({ success: true, data: [{ chainId: 56, network: 'EVM', name: 'BNB', decimals: 18 }] })
    if (url.includes('estimate-withdraw-fee')) return json({ success: true, data: { gasCost: state.fee } })
    const p = Object.fromEntries(init.body as URLSearchParams)
    if (url.endsWith('registerAndApproveAgent')) {
      expect(p.ipWhitelist).toBe('192.0.2.1')
      expect(p.canPerpTrade).toBe('false')
      expect(p.canWithdraw).toBe('true')
      return json({ code: 200 })
    }
    if (url.endsWith('user-withdraw-info'))
      return json({ balances: { BNB: { chainBalances: { 56: { perpMaxWithdrawAmount: '1' } } } } })
    if (url.endsWith('user-withdraw')) {
      state.sent++
      if (state.timeout) throw Error('Timeout')
      const action = withdrawalAction(
        { asset: 'BNB', receiver: owner, amount: '1', fee: '0.00023' },
        p.userNonce,
      )
      expect(await recoverTypedDataAddress({ ...action, signature: p.userSignature as Hex })).toBe(owner)
      return json({ withdrawId: '9007199254740993' })
    }
    throw Error(url)
  })
  const session = await openWithdrawals(
    { owner, account: { seed, owner, raw: '', signal: controller.signal } },
    new AbortController().signal,
  )
  const review = await session.review('BNB', '1', owner)
  return { session, review, state, controller }
}

it('signs a reviewed payout with the backup owner and submits only once', async () => {
  const { session, review, state } = await fixture()
  const first = session.submit(review)
  await expect(session.submit(review)).rejects.toThrow()
  expect(await first).toBe('9007199254740993')
  expect(state.sent).toBe(1)
})
it('requires fresh review after a fee change', async () => {
  const { session, review, state } = await fixture()
  state.fee = 0.001
  await expect(session.submit(review)).rejects.toThrow('Fee changed')
  expect(state.sent).toBe(0)
})
it('stops on account lock', async () => {
  const { session, review, state, controller } = await fixture()
  controller.abort()
  await expect(session.submit(review)).rejects.toThrow()
  expect(state.sent).toBe(0)
})
it('reports an uncertain result without replaying the payout', async () => {
  const { session, review, state } = await fixture()
  state.timeout = true
  expect(await session.submit(review)).toBeNull()
  await expect(session.submit(review)).rejects.toThrow()
  expect(state.sent).toBe(1)
})
