import { bscMainnet } from '../bsc.ts'
import { devices } from '../live/device'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, numberToHex, type Address, type EIP1193Provider, type Hex } from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { approveTrading, request } from '../live/trading-venue'
import { unlockBackup } from '../privacy/backup'

const utf = (s: string) => new TextEncoder().encode(s)
function derive(seed: Uint8Array, label: string) {
  if (seed.length !== 64 || !seed.slice(0, 32).some(Boolean) || !seed.slice(32).some(Boolean))
    throw Error('Account locked.')
  // Keep the v1 salt stable so backups restore the same Aster trading address.
  return hkdf(sha256, seed, utf('blindside/account/v1/bsc-56/aster'), utf(label), 32)
}
export function ownerKey(seed: Uint8Array) {
  const key = derive(seed, 'trading-owner')
  try {
    return bytesToHex(key)
  } finally {
    key.fill(0)
  }
}
export function ownerOf(seed: Uint8Array) {
  return privateKeyToAccount(ownerKey(seed)).address
}
export type Account = { seed: Uint8Array; raw: string; owner: Address; signal: AbortSignal }
export function checkSigningTab() {
  if (typeof document !== 'undefined' && document.hidden)
    throw Error('Return to blindside and check the status before continuing.')
}
export function ownerSigner(a: Account) {
  checkSigningTab()
  a.signal.throwIfAborted()
  const signer = privateKeyToAccount(ownerKey(a.seed))
  if (signer.address !== a.owner) throw Error('Account changed. Unlock again.')
  return signer
}
export async function verifyPassword(a: Account, password: string) {
  const seed = await unlockBackup(a.raw, password)
  try {
    a.signal.throwIfAborted()
    if (ownerOf(seed) !== a.owner) throw Error('Wrong account.')
  } finally {
    seed.fill(0)
  }
}
type Device = { name: string; address: Address; until: number; key: Hex }
const storeId = (a: Account) => 'blindside.aster.device.v1.' + bytesToHex(sha256(utf(a.owner)))
function seal(a: Account, device?: Device) {
  const key = derive(a.seed, 'aster-local-agent')
  try {
    const nonce = crypto.getRandomValues(new Uint8Array(24))
    const data = xchacha20poly1305(key, nonce, utf(storeId(a))).encrypt(utf(JSON.stringify(device)))
    localStorage.setItem(storeId(a), bytesToHex(new Uint8Array([...nonce, ...data])))
  } finally {
    key.fill(0)
  }
}
function read(a: Account): Device | undefined {
  a.signal.throwIfAborted()
  const raw = localStorage.getItem(storeId(a))
  if (!raw) return
  const key = derive(a.seed, 'aster-local-agent')
  try {
    const bytes = hexToBytes(raw as Hex)
    const d: Device = JSON.parse(
      new TextDecoder().decode(
        xchacha20poly1305(key, bytes.subarray(0, 24), utf(storeId(a))).decrypt(bytes.subarray(24)),
      ),
    )
    if (
      !d.name.startsWith('BS') ||
      privateKeyToAccount(d.key).address !== d.address ||
      !Number.isSafeInteger(d.until)
    )
      throw Error('Invalid device record.')
    return d
  } finally {
    key.fill(0)
  }
}
export type SessionInfo = { name: string; address: Address; until: number; local: boolean }
export async function sessions(a: Account) {
  const local = read(a)
  if (!local || local.until <= Date.now()) return []
  const { address, name, until } = local
  return [{ address, name, until, local: true }]
}
export async function tradingProvider(a: Account) {
  const [device] = await sessions(a)
  if (!device) throw Error('Enable Aster trading on this device first.')
  return agentProvider(a, device)
}
export async function changeAccess(a: Account, revoke?: SessionInfo) {
  const [existing] = await sessions(a)
  if (revoke) {
    if (existing?.address !== revoke.address) throw Error('Trading session changed.')
    localStorage.removeItem(storeId(a))
    return
  }
  if (existing) throw Error('Already enabled.')
  const key = generatePrivateKey(),
    address = privateKeyToAccount(key).address
  const device = { key, address, name: 'BS' + address.slice(2, 14), until: Date.now() + 86400000 }
  await approveTrading(a.owner, device, (data) => ownerSigner(a).signTypedData(data), a.signal)
  a.signal.throwIfAborted()
  seal(a, device)
  try {
    await request(await tradingProvider(a), a.owner, 'GET account', {}, a.signal)
  } catch (error) {
    if (!a.signal.aborted && read(a)?.address === address) localStorage.removeItem(storeId(a))
    throw error
  }
}
export function agentProvider(a: Account, device: SessionInfo) {
  async function current() {
    const d = read(a)
    if (
      !device.local ||
      !d ||
      d.address !== device.address ||
      d.until <= Date.now() ||
      device.until <= Date.now()
    )
      throw Error('Confirm access on this device to continue.')
    return d
  }
  const provider = {
    async request({ method }: { method: string }) {
      await current()
      if (method === 'eth_accounts') return [a.owner]
      if (method === 'eth_chainId') return numberToHex(bscMainnet.id)
      throw Error('Device access is limited to trading.')
    },
  } as unknown as EIP1193Provider
  devices.set(provider, {
    owner: a.owner,
    until: device.until,
    address: device.address,
    async sign(data) {
      const d = await current()
      if (!(await sessions(a)).some((s) => s.local && s.address === device.address))
        throw Error('Device no longer active.')
      a.signal.throwIfAborted()
      checkSigningTab()
      return privateKeyToAccount(d.key).signTypedData(data)
    },
  })
  return provider
}
