import { afterEach, expect, it, vi } from 'vitest'
import { hexToString, type EIP1193Provider, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { resolveFunding, startFunding } from '../src/privacy/funding'
import type { VaultInfo } from '../src/privacy/release'

const vault: VaultInfo = {
  address: ('0x' + '1'.repeat(40)) as Hex,
  verifier: ('0x' + '2'.repeat(40)) as Hex,
  deploy: ('0x' + '3'.repeat(64)) as Hex,
  chainId: 56,
  deployedBlock: 1n,
  asset: { symbol: 'BNB', decimals: 18 },
  exitBps: 50,
}
vi.mock('../src/privacy/bundle', () => ({
  manifest: {
    get vaults() {
      return [vault]
    },
    relayAddress: '0x' + '4'.repeat(40),
  },
}))
vi.mock('../src/privacy/release', () => ({
  network: { id: 56 },
  reader: { getCode: async () => '0x' },
  verifyVault: async () => {},
}))
afterEach(() => vi.unstubAllGlobals())

it('signs new payout requests as blindside and verifies existing signed tickets without changing their terms', async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const saved = new Map<string, string>()
  vi.stubGlobal('location', { origin: 'https://wallet.example' })
  vi.stubGlobal('sessionStorage', {
    length: 0,
    getItem: saved.get.bind(saved),
    setItem: saved.set.bind(saved),
  })
  vi.stubGlobal('localStorage', { length: 0, getItem: () => null })
  let prompt = ''
  const provider = {
    async request({ method, params }: { method: string; params: Hex[] }) {
      if (method === 'eth_accounts') return [account.address]
      if (method === 'eth_chainId') return '0x38'
      expect(method).toBe('personal_sign')
      prompt = hexToString(params[0])
      return account.signMessage({ message: prompt })
    },
  } as unknown as EIP1193Provider
  const id = await startFunding(vault, { address: account.address, provider }, 3000n, 20n)
  expect(prompt).toMatch(/^blindside \| Confirm my receiving wallet\n/)
  const current = await resolveFunding(id)
  const key = 'stealth.bsc.payout.v1.' + id
  const legacy = JSON.parse(saved.get(key)!)
  legacy.signature = await account.signMessage({ message: prompt.replace(/^blindside \| /, 'Stealth | ') })
  saved.set(key, JSON.stringify(legacy))
  expect(await resolveFunding(id)).toEqual(current)
  saved.set(key, JSON.stringify({ ...legacy, amount: '3001' }))
  await expect(resolveFunding(id)).rejects.toThrow()
})
