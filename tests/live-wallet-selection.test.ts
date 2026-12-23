import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAddress, zeroAddress, type EIP1193Provider } from 'viem'
import { getTradingTarget, saveTradingTarget, clearTradingTarget } from '../src/live/trading-target'
import { injectedWallet, selectWallet, selectionError } from '../src/live/wallet-choice'
import { TradingAccount } from '../src/live/TradingAccount'
import { TradingSetup } from '../src/live/TradingSetup'
import { WalletProvider } from '../src/live/WalletSession'

const wallet = '0x' + 'a'.repeat(40)
const selected = getAddress(wallet)
const second = '0x' + 'b'.repeat(40)

function browser() {
  const data = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  })
  const request = vi.fn(async ({ method }: { method: string }) => {
    if (method === 'wallet_requestPermissions') return []
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [wallet]
    throw Error('No wallet signing allowed')
  })
  const provider = { request } as unknown as EIP1193Provider
  const ui = Object.assign(new EventTarget(), { ethereum: provider })
  vi.stubGlobal('window', ui)
  return { provider, request, data, ui }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('trading and funding wallet setup', () => {
  it('connects without signing or exposing the account to a service', async () => {
    const { request, data } = browser()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await selectWallet(injectedWallet())).toBe(selected)
    expect(request.mock.calls).toEqual([[{ method: 'eth_requestAccounts' }], [{ method: 'eth_accounts' }]])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(data.size).toBe(0)
  })
  it('asks the wallet for account access only when the picker is chosen', async () => {
    const { provider, request } = browser()
    expect(await selectWallet(provider, true)).toBe(selected)
    expect(request.mock.calls[0][0]).toEqual({
      method: 'wallet_requestPermissions',
      params: [{ eth_accounts: {} }],
    })
    expect(request.mock.calls.map(([r]) => r.method)).toEqual([
      'wallet_requestPermissions',
      'eth_accounts',
      'eth_accounts',
    ])
  })
  it('refuses a changing account, an invalid address or an unsupported picker', async () => {
    const { provider, request } = browser()
    request.mockResolvedValueOnce([second])
    await expect(selectWallet(provider)).rejects.toThrow(/changed/)
    request.mockResolvedValueOnce([zeroAddress])
    await expect(selectWallet(provider)).rejects.toThrow()
    request.mockRejectedValueOnce({ code: 4200 })
    await expect(selectWallet(provider, true)).rejects.toThrow(/Select the account in your wallet/)
    request.mockRejectedValueOnce({ code: 4001 })
    await expect(selectWallet(provider)).rejects.toThrow(/declined/)
    expect(selectionError(Error('sensitive wallet error'))).not.toContain('sensitive')
  })
  it('only carries an explicitly chosen public target and market for 15 minutes', () => {
    vi.useFakeTimers()
    const { data, ui } = browser()
    const dispatch = vi.fn()
    ui.addEventListener('stealth:trading-target', dispatch)
    expect(getTradingTarget()).toBeUndefined()
    const target = saveTradingTarget(wallet, 'ETH')
    expect(target).toEqual({ address: selected, coin: 'ETH', expiresAt: Date.now() + 900000 })
    expect([...data.values()]).toEqual([JSON.stringify(target)])
    expect(getTradingTarget()).toEqual(target)
    expect(dispatch).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(900000)
    expect(getTradingTarget()).toBeUndefined()
    expect(data.size).toBe(0)
    saveTradingTarget(second, 'ASTER')
    clearTradingTarget()
    expect(getTradingTarget()).toBeUndefined()
    expect(data.size).toBe(0)
  })
  it('rejects corrupted, extended or inaccessible selection storage', () => {
    const { data } = browser()
    const t = saveTradingTarget(wallet, 'BTC')
    const id = [...data.keys()][0]
    for (const patch of [
      { address: zeroAddress },
      { coin: 'XYZ' },
      { issuer: wallet },
      { expiresAt: Date.now() + 1e7 },
    ]) {
      data.set(id, JSON.stringify({ ...t, ...patch }))
      expect(getTradingTarget()).toBeUndefined()
    }
    data.set(id, '{')
    expect(getTradingTarget()).toBeUndefined()
    vi.stubGlobal('sessionStorage', undefined)
    expect(getTradingTarget()).toBeUndefined()
    expect(() => saveTradingTarget(wallet, 'SOL')).toThrow(/Copy your trading address/)
  })
  it('requires authorization for Aster account data without prompting on load', () => {
    const { request } = browser()
    const setup = renderToStaticMarkup(createElement(TradingSetup))
    const trading = renderToStaticMarkup(
      createElement(WalletProvider, { children: createElement(TradingAccount) }),
    )
    expect(setup).toContain('Choose a trading account')
    expect(trading).toContain('Connect trading wallet')
    expect(request).not.toHaveBeenCalled()
  })
})
