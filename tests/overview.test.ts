import { afterEach, describe, expect, it, vi } from 'vitest'
import { overviewReader } from '../src/markets/overview'
import { COINS, readTickers, readTrends } from '../src/markets/market'
import { overviewBalance } from '../src/account/overview-balance'
import type { VaultInfo } from '../src/privacy/release'
import type { Account } from '../src/account/identity'
import { scan } from '../src/privacy/scan'

vi.mock('../src/privacy/scan', () => ({ scan: vi.fn() }))
vi.mock('../src/privacy/keys', () => ({ accountKeys: () => ({ view: new Uint8Array([1, 2]), secret: 5n }) }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
describe('overview read isolation', () => {
  it('shares pending scans only within one unlock and deployment and forgets results on lock', async () => {
    const control = new AbortController()
    const account = { signal: control.signal } as Account
    const v = {} as VaultInfo
    const read = overviewBalance(account, v)
    vi.mocked(scan).mockResolvedValue({ total: 8n } as Awaited<ReturnType<typeof scan>>)
    const first = read.refresh()
    expect(overviewBalance(account, v).refresh()).toBe(first)
    await first
    expect(scan).toHaveBeenCalledTimes(1)
    expect(read.recent()?.value).toBe(8n)
    expect(overviewBalance({ ...account }, v).recent()).toBeUndefined()
    expect(overviewBalance(account, { ...v }).recent()).toBeUndefined()
    const late = read.refresh()
    control.abort()
    await expect(late).rejects.toThrow()
    expect(read.recent()).toBeUndefined()
    expect(read.keys.view.every((n) => n === 0)).toBe(true)
    expect(() => overviewBalance(account, v)).toThrow()
  })
  it('bounds public snapshot age, ignores out-of-order replies and falls back on invalid data', async () => {
    const start = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(start)
    const data = Object.fromEntries(COINS.map((c) => [c, { change: 0, mark: 8, volume: 1 }]))
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ at: start, data }))
      .mockResolvedValueOnce(Response.json({ at: start - 10, data }))
      .mockResolvedValueOnce(Response.json({ at: start, data }))
      .mockResolvedValueOnce(Response.json({ at: start + 30001, data: {} }))
    vi.stubGlobal('fetch', request)
    const direct = vi.fn(async () => readTickers(data))
    const reader = overviewReader('tickers', 15000, readTickers, direct)
    const signal = new AbortController().signal
    const saved = await reader.load(signal)
    expect(saved.data.ASTER.mark).toBe(8)
    expect(await reader.load(signal)).toBe(saved)
    expect(direct).not.toHaveBeenCalled()
    time.mockReturnValue(start + 30001)
    expect(reader.recent()).toBeUndefined()
    await reader.load(signal)
    await reader.load(signal)
    expect(direct).toHaveBeenCalledTimes(2)
    expect(() => readTrends({ ASTER: [1, 2] })).toThrow()
    expect(() => readTrends({ ETH: Array(96).fill(-1) })).toThrow()
  })
})
