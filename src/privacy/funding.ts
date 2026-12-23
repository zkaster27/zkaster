import {
  bytesToHex,
  formatEther,
  getAddress,
  stringToHex,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem'
import { manifest } from './bundle'
import { reader, verifyVault, type VaultInfo } from './release'
import { requireAccount, type Payer } from './service'
import { confirmedTransaction, grossFor } from './transactions'
import { validHash } from './links'
import { matchesWalletSignature, walletPrefix } from '../wallet-message'

type Ticket = {
  id: string
  vault: Address
  deploy: Hash
  to: Address
  amount: string
  reserve: string
  issued: number
  signature: Hex
  state: 'draft' | 'submitted' | 'confirmed'
  tx?: Hash
}
const lifetime = 15 * 60000
const prefix = 'stealth.bsc.payout.v1.'
const marker = 'stealth.bsc.reserved.v1.'
function check(value: unknown): asserts value {
  if (!value) throw Error('This wallet funding request is invalid, used or expired.')
}
function message(t: Ticket, v: VaultInfo) {
  return [
    walletPrefix + 'Confirm my receiving wallet',
    location.origin,
    'BNB Smart Chain ID ' + v.chainId,
    'Vault ' + v.address,
    'Deployment ' + v.deploy,
    'My wallet ' + t.to,
    'For funding ' + formatEther(BigInt(t.amount)) + ' BNB',
    'Gas reserve ' + formatEther(BigInt(t.reserve)) + ' BNB',
    'Net payout ' + formatEther(BigInt(t.reserve) + BigInt(t.amount)) + ' BNB',
    'Request ' + t.id,
    'Expires ' + new Date(t.issued + lifetime).toISOString(),
    'This signature verifies control of the receiving wallet. It does not authorize a transfer or a swap.',
  ].join('\n')
}
function key(id: string) {
  check(/^[0-9a-f]{48}$/.test(id))
  return prefix + id
}
function serialize(t: Ticket) {
  sessionStorage.setItem(key(t.id), JSON.stringify(t))
}
function prune() {
  for (const [storage, start, ttl] of [
    [sessionStorage, prefix, 86400000],
    [localStorage, marker, lifetime + 1000],
  ] as const) {
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i)
      if (!k?.startsWith(start)) continue
      try {
        const n =
          start === prefix ? JSON.parse(storage.getItem(k) ?? '{}').issued : Number(storage.getItem(k))
        if (!Number.isSafeInteger(n) || Date.now() >= n + ttl) storage.removeItem(k)
      } catch {
        storage.removeItem(k)
      }
    }
  }
}
async function read(id: string) {
  const t = JSON.parse(sessionStorage.getItem(key(id)) ?? 'null') as Ticket | null
  check(
    t &&
      t.id === id &&
      Number.isSafeInteger(t.issued) &&
      Date.now() >= t.issued - 30000 &&
      Date.now() < t.issued + 86400000,
  )
  const v = manifest.vaults.find((v) => !v.asset.address && v.address === t.vault && v.deploy === t.deploy)
  check(
    v &&
      manifest.relayAddress &&
      getAddress(t.to) === t.to &&
      t.to !== zeroAddress &&
      ![v.address, v.verifier, manifest.relayAddress, v.feeCollector].includes(t.to),
  )
  check(
    typeof t.amount === 'string' &&
      typeof t.reserve === 'string' &&
      /^[1-9]\d{0,38}$/.test(t.amount) &&
      /^[1-9]\d{0,38}$/.test(t.reserve),
  )
  const net = BigInt(t.amount) + BigInt(t.reserve)
  grossFor(v, net)
  check(
    /^0x[0-9a-f]{130}$/i.test(t.signature) &&
      (await matchesWalletSignature(message(t, v), t.signature, t.to)),
  )
  return { v, t, net }
}
async function isWallet(address: Address) {
  const code = await reader.getCode({ address })
  if (code && code !== '0x')
    throw Error('Select a separate BNB Smart Chain account without contract code for Aster deposits.')
}
export async function startFunding(v: VaultInfo, p: Payer, amount: bigint, reserve: bigint) {
  check(!v.asset.address && !!manifest.relayAddress && amount > 0n && reserve > 0n)
  grossFor(v, amount + reserve)
  await Promise.all([requireAccount(p), verifyVault(v), isWallet(p.address)])
  prune()
  const id = bytesToHex(crypto.getRandomValues(new Uint8Array(24))).slice(2)
  const t: Ticket = {
    id,
    issued: Date.now(),
    vault: v.address,
    deploy: v.deploy,
    to: p.address,
    amount: String(amount),
    reserve: String(reserve),
    state: 'draft',
    signature: '0x',
  }
  t.signature = await p.provider.request({
    method: 'personal_sign',
    params: [stringToHex(message(t, v)), p.address],
  })
  await requireAccount(p)
  serialize(t)
  await resolveFunding(id)
  return id
}
export async function resolveFunding(id: string) {
  const { v, t, net } = await read(id)
  check(
    t.state === 'draft' && !t.tx && !localStorage.getItem(marker + id) && Date.now() < t.issued + lifetime,
  )
  return {
    vault: v.address,
    to: t.to,
    net,
    expiresAt: t.issued + lifetime,
    label: 'BNB Smart Chain wallet for perps funding',
  }
}
export async function reserveFunding(id: string) {
  const { t } = await read(id)
  await isWallet(t.to)
  if (!navigator.locks) throw Error('Open this request in a browser with secure tab locking.')
  await navigator.locks.request(marker + id, async () => {
    await resolveFunding(id)
    localStorage.setItem(marker + id, String(t.issued))
    serialize({ ...t, state: 'submitted' })
  })
}
async function checkPayout(id: string, tx: Hash) {
  const { t, v, net } = await read(id)
  check((t.state === 'submitted' || t.state === 'confirmed') && validHash(tx) && (!t.tx || t.tx === tx))
  const [{ signals: s, payout }, payment] = await Promise.all([
    confirmedTransaction(v, tx),
    reader.getTransaction({ hash: tx }),
  ])
  check(
    s[1] &&
      !s[7] &&
      s[5] === BigInt(t.to) &&
      payout === net &&
      getAddress(payment.from) === manifest.relayAddress,
  )
  return t
}
export async function recordFunding(id: string, tx: Hash): Promise<void> {
  const t = await checkPayout(id, tx)
  serialize({ ...t, state: 'confirmed', tx })
}
export async function loadTransfer(id: string) {
  const { t } = await read(id)
  check(t.state === 'confirmed' && t.tx)
  await checkPayout(id, t.tx)
  return { owner: t.to, amount: formatEther(BigInt(t.amount)), reserve: formatEther(BigInt(t.reserve)) }
}
export function forgetTransfer(id: string) {
  sessionStorage.removeItem(key(id))
}
