import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { commitVault, loadVault, seal, unseal } from '../src/storage'
import { newVault } from '../src/ledger'
describe('encrypted storage', () => {
  it('authenticates encrypted state and revision with a non-exportable key', async () => {
    const v = newVault(),
      data = await seal(v)
    expect(data.key.extractable).toBe(false)
    expect(await unseal(data)).toEqual(v)
    expect(new TextDecoder().decode(data.ciphertext)).not.toContain(v.profiles[0].notes.BNB.secret)
    await expect(unseal({ ...data, revision: 'incorrect' })).rejects.toThrow()
    new Uint8Array(data.ciphertext)[0] ^= 1
    await expect(unseal(data)).rejects.toThrow()
  })
  it('serializes simultaneous initializations and rejects stale writes across tabs', async () => {
    const [a, b] = await Promise.all([loadVault(), loadVault()])
    expect(a).toEqual(b)
    const next = structuredClone(a)
    next.profiles[0].available = 101
    await commitVault(a, next)
    await expect(commitVault(b, newVault())).rejects.toThrow(/another tab/)
    expect((await loadVault()).profiles[0].available).toBe(101)
  })
})
