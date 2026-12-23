import { bytesToHex, formatUnits, keccak256, parseUnits, stringToHex, zeroHash, type Hash } from 'viem'
import { parseRecipient, noteDomain } from './keys'
import type { VaultInfo } from './release'
import { FIELD, noteCommitment, type VaultNote } from './model'

export const validHash = (h: unknown): h is Hash =>
  typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h) && h !== zeroHash
export const pretty = (v: VaultInfo, amount: bigint) => formatUnits(amount, v.asset.decimals)
export function quantity(v: VaultInfo, raw: string) {
  if (
    typeof raw !== 'string' ||
    !/^(0|[1-9]\d{0,38})(\.\d{1,36})?$/.test(raw) ||
    (raw.split('.')[1]?.length ?? 0) > v.asset.decimals
  )
    throw Error('Use a plain amount with up to ' + v.asset.decimals + ' decimal places.')
  const n = parseUnits(raw, v.asset.decimals)
  if (n <= 0n || n >= 1n << 128n) throw Error('Enter a positive amount within a single note.')
  return n
}
const checksum = (s: string) => keccak256(stringToHex(s)).slice(2, 18)
// The displayed address has its own checksum. Both prefixes wrap the same note keys.
function addressFor(prefix: 'blindside3' | 'stealth3', v: VaultInfo, recipient: string) {
  parseRecipient(recipient)
  const body = [prefix, v.chainId, v.deploy.toLowerCase(), recipient].join('.')
  return body + '.' + checksum(body)
}
export function privateAddress(v: VaultInfo, recipient: string) {
  return addressFor('blindside3', v, recipient)
}
function recipientOf(v: VaultInfo, value: string) {
  const to = value.split('.')[3] ?? ''
  const prefix = value.startsWith('stealth3.') ? 'stealth3' : 'blindside3'
  if (value.length > 310 || addressFor(prefix, v, to) !== value)
    throw Error('Use a private address for this asset and vault.')
  return to
}

export function paymentLink(
  v: VaultInfo,
  recipient: string,
  amount = '',
  until = 0,
  origin = location.origin,
) {
  const p = new URLSearchParams({ pay: privateAddress(v, recipient) })
  if (amount) p.set('amount', pretty(v, quantity(v, amount)))
  if (until) {
    if (!Number.isSafeInteger(until) || until <= Date.now()) throw Error('Choose a future expiration.')
    p.set('until', String(until))
  }
  return origin + '/private#' + p
}
function params(hash: string, kind: 'pay' | 'receipt', optional: string[]) {
  const invalid = () => Error('This blindside link is invalid or expired.')
  if (hash.length > 900 || !hash.startsWith('#' + kind + '=')) throw invalid()
  const p = new URLSearchParams(hash.slice(1))
  if ('#' + p !== hash) throw invalid()
  for (const name of p.keys())
    if ((name !== kind && !optional.includes(name)) || p.getAll(name).length !== 1 || !p.get(name))
      throw invalid()
  return p
}
export function readPayment(v: VaultInfo, str: string, origin = location.origin) {
  if (str.startsWith('blindside3.') || str.startsWith('stealth3.'))
    return { to: recipientOf(v, str), amount: '', until: 0 }
  if (!str.startsWith(origin + '/private#pay='))
    throw Error('Use a blindside address or a payment link from this site.')
  const p = params(str.slice(origin.length + 8), 'pay', ['amount', 'until'])
  const until = p.get('until') ?? ''
  if (until && (!/^\d{13}$/.test(until) || Number(until) <= Date.now()))
    throw Error('This payment request has expired.')
  const amount = p.get('amount') ?? ''
  if (amount) quantity(v, amount)
  return { to: recipientOf(v, p.get('pay') ?? ''), amount, until: Number(until) }
}

export type Disclosure = { recipient: string; amount: string; opening: Hash }
export type Receipt = Disclosure & { tx: Hash }
export function disclosure(recipient: string, amount: bigint): Disclosure {
  return {
    recipient,
    amount: String(amount),
    opening: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
  }
}
// Bind the entire private address (including its viewing key) to the
// commitment without publishing the viewing key's private half.
export function paymentNote(v: VaultInfo, d: Disclosure): VaultNote {
  if (!validHash(d.opening)) throw Error('Invalid receipt opening.')
  const { owner } = parseRecipient(d.recipient)
  const digest = keccak256(
    stringToHex([noteDomain(v), 'receipt', d.recipient, d.amount, d.opening].join('/')),
  )
  const note = { owner, amount: d.amount, salt: String((BigInt(digest) % (FIELD - 1n)) + 1n) }
  noteCommitment(note)
  return note
}
export function receiptLink(v: VaultInfo, d: Receipt, origin = location.origin) {
  if (!validHash(d.tx)) throw Error('Missing transaction hash.')
  paymentNote(v, d)
  return (
    origin +
    '/private#' +
    new URLSearchParams({
      receipt: d.tx,
      to: privateAddress(v, d.recipient),
      amount: d.amount,
      opening: d.opening,
    })
  )
}
export function readReceipt(v: VaultInfo, hash: string): Receipt {
  const p = params(hash, 'receipt', ['to', 'amount', 'opening'])
  const tx = p.get('receipt'),
    opening = p.get('opening')
  if (!validHash(tx) || !validHash(opening)) throw Error('Malformed private payment receipt.')
  const d = { tx, opening, recipient: recipientOf(v, p.get('to') ?? ''), amount: p.get('amount') ?? '' }
  paymentNote(v, d)
  return d
}

export function readRoute(hash: string, vaults: VaultInfo[], origin = location.origin) {
  if (!hash) return { kind: 'wallet' } as const
  if (/^#fund=[A-Za-z0-9_-]{1,128}$/.test(hash)) return { kind: 'fund', id: hash.slice(6) } as const
  if (hash.length > 900) throw Error('Invalid blindside link.')
  const args = new URLSearchParams(hash.slice(1))
  const id = (args.get('pay') || args.get('to') || '').split('.')[2]
  const vault = vaults.find((v) => v.deploy.toLowerCase() === id)
  if (!vault) throw Error('This link does not match an active vault.')
  if (hash.startsWith('#receipt='))
    return { kind: 'receipt', vault, receipt: readReceipt(vault, hash) } as const
  const link = origin + '/private' + hash
  return { kind: 'pay', vault, link, ...readPayment(vault, link, origin) } as const
}
