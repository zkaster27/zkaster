import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zeroAddress, zeroHash } from 'viem'
import { checkPayment } from '../src/live/Verify'

const hash = '0x' + '1'.repeat(64)
const blockHash = '0x' + '2'.repeat(64)
const from = '0x' + '3'.repeat(40)
const to = '0x' + '4'.repeat(40)
const fixture = () => ({
  chain: '0x38',
  receipt: { transactionHash: hash, blockHash, blockNumber: '0x20', from, to, status: '0x1' },
  tx: {
    hash,
    blockHash,
    blockNumber: '0x20',
    from,
    to,
    input: '0x',
    value: '0x112210f47de98115',
    chainId: '0x38',
  },
  block: { hash: blockHash, number: '0x20', transactions: [hash] },
  finalized: { hash: blockHash, number: '0x20', transactions: [hash] },
  missing: false,
})
let snapshot = fixture()
beforeEach(() => {
  snapshot = fixture()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const { id, method, params } = JSON.parse(init.body as string)
      expect(String(url)).toMatch(/^https:\/\/bsc-dataseed\.bnbchain\.org\/?$/)
      expect(init).toMatchObject({
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      })
      const respond = (result: unknown) => Response.json({ id, result, jsonrpc: '2.0' })
      switch (method) {
        case 'eth_chainId':
          return respond(snapshot.chain)
        case 'eth_getTransactionReceipt':
          expect(params).toEqual([hash])
          return respond(snapshot.missing ? null : snapshot.receipt)
        case 'eth_getTransactionByHash':
          expect(params).toEqual([hash])
          return respond(snapshot.tx)
        case 'eth_getBlockByNumber':
          return respond(params[0] === 'finalized' ? snapshot.finalized : snapshot.block)
        default:
          throw Error('Unexpected network action')
      }
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())
describe('BNB Smart Chain payment receipt', () => {
  it('does not query for links, invalid hashes or an all-zero hash', async () => {
    for (const entry of ['', zeroHash, 'https://example.com/tx/' + hash, '0x03', hash + '0'])
      await expect(checkPayment(entry)).rejects.toThrow(/full transaction/)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('stops before sending the hash if the network fails verification', async () => {
    snapshot.chain = '0x61'
    await expect(checkPayment(hash)).rejects.toThrow(/network/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('distinguishes missing, reverted, included and finalized without exposing the source account', async () => {
    snapshot.missing = true
    expect(await checkPayment(hash)).toEqual({ stage: 'pending' })
    snapshot.missing = false
    snapshot.receipt.status = '0x0'
    expect((await checkPayment(hash)).stage).toBe('reverted')
    snapshot.receipt.status = '0x1'
    snapshot.finalized.number = '0x1f'
    expect((await checkPayment(hash)).stage).toBe('included')
    snapshot.finalized.number = '0x20'
    expect(await checkPayment('  ' + hash + '  ')).toEqual({
      stage: 'finalized',
      amount: '1.234567890123456789',
      recipient: to,
      block: '32',
    })
  })
  it('requires canonical receipt and block evidence', async () => {
    for (const override of [
      { from: to },
      { to: from },
      { transactionHash: blockHash },
      { blockHash: hash },
      { status: '0x2' },
    ]) {
      snapshot = fixture()
      Object.assign(snapshot.receipt, override)
      await expect(checkPayment(hash)).rejects.toThrow()
    }
    snapshot = fixture()
    snapshot.block.transactions = []
    await expect(checkPayment(hash)).rejects.toThrow()
    snapshot = fixture()
    snapshot.finalized.hash = hash
    await expect(checkPayment(hash)).rejects.toThrow()
  })
  it('rejects other assets, zero amounts, wrong hashes and contract calldata', async () => {
    for (const change of [
      { hash: blockHash },
      { chainId: '0x61' },
      { input: '0xa9059cbb' },
      { value: '0x0' },
      { to: zeroAddress },
      { to: null },
    ]) {
      snapshot = fixture()
      Object.assign(snapshot.tx, change)
      await expect(checkPayment(hash)).rejects.toThrow()
    }
  })
})
