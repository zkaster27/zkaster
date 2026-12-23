import { afterEach, expect, it, vi } from 'vitest'
import { numberToHex, type EIP1193Provider } from 'viem'
import { reviewDeposit, submitDeposit, confirmDeposit } from '../src/live/aster-deposit'
import { depositCall } from '../src/live/deposit-call'

const from = '0x1111111111111111111111111111111111111111'
const recipient = '0x2222222222222222222222222222222222222222'
const hash = '0x' + '3'.repeat(64)
const call = depositCall(recipient, '0.1')
const rpc = vi.hoisted(() => ({
  getChainId: async () => 56,
  getBalance: async () => 10n ** 18n,
  getCode: async () => '0x1234',
  getGasPrice: async () => 1000000000n,
  estimateGas: async () => 50000n,
  waitForTransactionReceipt: vi.fn(),
  getTransaction: vi.fn(),
}))
vi.mock('viem', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem')>()),
  createPublicClient: () => rpc,
}))
function wallet() {
  let current = from
  const send = vi.fn((_params: unknown) => hash)
  const provider = {
    request: async ({ method, params }: { method: string; params: unknown }) => {
      if (method === 'eth_chainId') return '0x38'
      if (method === 'eth_accounts') return [current]
      if (method === 'eth_sendTransaction') return send(params)
      throw Error(method)
    },
  } as unknown as EIP1193Provider
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  return {
    provider,
    send,
    switchAccount: () => {
      current = recipient
    },
  }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
it('binds one confirmation to the exact Aster deposit and verifies the mined calldata', async () => {
  const { provider, send } = wallet()
  const review = await reviewDeposit(provider, from, recipient, '0.1')
  await expect(submitDeposit(provider, { ...review, value: 1n }, true)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  const receipt = await submitDeposit(provider, review, true)
  await expect(submitDeposit(provider, review, true)).rejects.toThrow()
  expect(send).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith([
    {
      from,
      to: call.to,
      chainId: 56,
      value: numberToHex(call.value),
      data: call.data,
      gas: numberToHex(60000),
    },
  ])
  rpc.waitForTransactionReceipt.mockResolvedValue({ transactionHash: hash, status: 'success' })
  rpc.getTransaction.mockResolvedValue({ ...call, input: call.data, chainId: 56, from })
  expect(await confirmDeposit(receipt)).toBe(true)
  rpc.getTransaction.mockResolvedValue({ ...call, input: '0x', chainId: 56, from })
  await expect(confirmDeposit(receipt)).rejects.toThrow(/Unexpected transaction/)
})
it('blocks expired reviews, insufficient gas and paying wallet changes', async () => {
  const { provider, send, switchAccount } = wallet()
  await expect(reviewDeposit(provider, from, recipient, '0.999999')).rejects.toThrow(/gas/)
  vi.useFakeTimers()
  const review = await reviewDeposit(provider, from, recipient, '0.1')
  vi.advanceTimersByTime(61000)
  await expect(submitDeposit(provider, review, true)).rejects.toThrow(/expired/)
  const next = await reviewDeposit(provider, from, recipient, '0.1')
  switchAccount()
  await expect(submitDeposit(provider, next, true)).rejects.toThrow(/changed/)
  expect(send).not.toHaveBeenCalled()
})
