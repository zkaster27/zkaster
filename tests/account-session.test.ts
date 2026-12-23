import { afterEach, describe, it, expect, vi } from 'vitest'
import { createBackup, rewrapBackup, unlockBackup } from '../src/privacy/backup'
import { generateKeys } from '../src/privacy/keys'
import {
  agentProvider,
  changeAccess,
  sessions,
  ownerOf,
  ownerKey,
  verifyPassword,
  type Account,
} from '../src/account/identity'
import { recoverTypedDataAddress, type Hex } from 'viem'
import { request, typedMessage } from '../src/live/trading-venue'
function offline() {
  const seed = generateKeys(),
    ctl = new AbortController(),
    owner = ownerOf(seed)
  const a: Account = { seed, owner, signal: ctl.signal, raw: '' }
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => storage.get(id) ?? null,
    setItem: (id: string, v: string) => storage.set(id, v),
    removeItem: (id: string) => storage.delete(id),
  })
  const messages: string[] = []
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const params = (options.body as URLSearchParams) ?? new URL(url).searchParams
    const signature = params.get('signature') as Hex
    params.delete('signature')
    const register = url.endsWith('registerAndApproveAgent')
    const data = typedMessage(params.toString(), register ? 56 : 1666)
    const signer = await recoverTypedDataAddress({ ...data, signature })
    expect(signer).toBe(register ? owner : params.get('signer'))
    expect(params.get('user')).toBe(owner)
    messages.push(params.toString())
    return Response.json(register ? { code: 200 } : { canTrade: true })
  })
  return { a, ctl, storage, messages }
}
afterEach(() => vi.unstubAllGlobals())
describe('One account', () => {
  it('restores the pinned Aster owner from a re-encrypted backup', async () => {
    const fixture = Uint8Array.from({ length: 64 }, (_, i) => i)
    const password = 'disposable backup fixture'
    const raw = await rewrapBackup(fixture, password)
    const restored = await unlockBackup(raw, password)
    const expected = '0xeB0f0B2a428653b649Ff22F3Ac004A887D91Fa6D'
    expect(ownerOf(fixture)).toBe(expected)
    expect(ownerOf(restored)).toBe(expected)
  })
  it('restores the same trading owner with the v3 backup and fails closed on lock', async () => {
    const password = 'account recovery example only'
    const raw = await createBackup(password)
    const seed = await unlockBackup(raw, password)
    const owner = ownerOf(seed)
    expect(ownerOf(await unlockBackup(raw, password))).toEqual(owner)
    expect(ownerOf(generateKeys())).not.toEqual(owner)
    await expect(
      verifyPassword(
        { raw, owner, seed, signal: new AbortController().signal },
        'another invalid passphrase',
      ),
    ).rejects.toThrow()
    seed.fill(0)
    expect(() => ownerKey(seed)).toThrow()
  })
  it('authorizes only Aster perpetuals with a locally encrypted expiring agent', async () => {
    const { a, storage, messages } = offline()
    await changeAccess(a)
    expect(messages[0]).toMatch(
      /&signatureChainId=56&canSpotTrade=false&canPerpTrade=true&canWithdraw=false&ipWhitelist=$/,
    )
    const [d] = await sessions(a)
    expect(messages[0]).toContain('agentAddress=' + d.address)
    expect(messages[1]).toContain('signer=' + d.address)
    expect([...storage.values()].join('')).not.toContain(d.address)
    const provider = agentProvider(a, d)
    await changeAccess(a, d)
    expect(await sessions(a)).toEqual([])
    await expect(request(provider, a.owner, 'GET account')).rejects.toThrow()
  })
  it('fails closed on lock and device record replacement', async () => {
    const { a, ctl, storage } = offline()
    await changeAccess(a)
    const [d] = await sessions(a)
    const provider = agentProvider(a, d)
    storage.set([...storage.keys()][0], '0xdead')
    await expect(sessions(a)).rejects.toThrow()
    ctl.abort()
    await expect(request(provider, a.owner, 'GET account')).rejects.toThrow()
  })
})
