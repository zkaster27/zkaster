import { afterEach, describe, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { estimate, bnbText, nativeBalance, walletAddress } from '../src/live/balance-read'

const address = '0x' + '1'.repeat(40)
const read = (signal = new AbortController().signal) => nativeBalance(address, signal)
const fixture = (results: unknown[]) => {
  const seen: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(String(url)).toMatch(/^https:\/\/bsc-dataseed\.bnbchain\.org\/?$/)
      expect(init).toMatchObject({
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      })
      const { id, method, params } = JSON.parse(init.body as string)
      if (method === 'eth_getBalance') expect(params).toEqual([address, 'latest'])
      else expect(method).toBe('eth_chainId')
      seen.push(method)
      return Response.json({ id, jsonrpc: '2.0', result: results.shift() })
    }),
  )
  return seen
}
afterEach(() => vi.unstubAllGlobals())
describe('BNB Smart Chain native balance', () => {
  it('requests only the exact native amount on chain 56 and distinguishes a real zero', async () => {
    const seen = fixture(['0x38', '0x112210f47de98115', '0x38', '0x0'])
    expect(await read()).toBe(1234567890123456789n)
    expect(await read()).toBe(0n)
    expect(seen).toEqual(['eth_chainId', 'eth_getBalance', 'eth_chainId', 'eth_getBalance'])
  })
  it('rejects invalid and changed accounts before sending an address', async () => {
    const seen = fixture(['0x61', '0x38'])
    for (const candidate of [undefined, '', zeroAddress, '0x123'])
      expect(walletAddress(candidate)).toBeUndefined()
    await expect(nativeBalance(zeroAddress, new AbortController().signal)).rejects.toThrow()
    expect(seen).toEqual([])
    await expect(read()).rejects.toThrow(/BNB Smart Chain/)
    await expect(read(AbortSignal.abort())).rejects.toThrow()
    expect(seen).not.toContain('eth_getBalance')
  })
  it('rejects malformed RPC balances instead of replacing them with zero', async () => {
    for (const wrong of [null, '', false, '0x', '0x00', '0x-1', '0x' + 'f'.repeat(65)]) {
      fixture(['0x38', wrong])
      await expect(read()).rejects.toThrow()
    }
  })
  it('retains all significant BNB digits and requires valid price data for USD', () => {
    expect(bnbText(1n)).toBe('0.000000000000000001')
    expect(bnbText(1234567891234567890123n)).toBe('1,234.567891234567890123')
    for (const price of [undefined, 0, -1, NaN, Infinity]) expect(estimate(1n, price)).toBeUndefined()
    expect(estimate(1n, 40)).toBe('< $0.01')
    expect(estimate(0n, 40)).toBe('≈ $0.00')
    expect(estimate(10n ** 18n, 40)).toBe('≈ $40.00')
  })
})
