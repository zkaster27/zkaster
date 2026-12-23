import { bscMainnet } from '../bsc.ts'
// A listing is opt-in, signed and specific to an origin and one asset vault.
// No private address or long-lived key is derived from a directory signature.
import { getAddress, isAddress, keccak256, zeroAddress, zeroHash, type Address, type Hex } from 'viem'
import { x25519 } from '@noble/curves/ed25519.js'
import { hexToBytes } from 'viem'
import { matchesWalletSignature, walletPrefix } from '../wallet-message.ts'

export const listingLifetime = 7 * 86400_000
export type ListingBody = { chain: number; deploy: Hex; address: Address; recipient: string; issued: number }
export type Listing = ListingBody & { signature: Hex }
export function listingMessage(body: ListingBody, origin = location.origin) {
  return [
    walletPrefix + (body.recipient ? 'Publish my receiving address' : 'Remove my receiving address'),
    origin,
    'Chain ' + body.chain,
    'Deployment ' + body.deploy,
    'Wallet ' + body.address,
    'Recipient ' + (body.recipient || 'removed'),
    'Issued ' + body.issued,
    'Expires ' + (body.issued + listingLifetime),
    'This changes a public address mapping only. It cannot spend my notes.',
  ].join('\n')
}
const field = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
function validRecipient(value: string) {
  if (!/^st3_[0-9a-f]{136}$/.test(value)) return false
  const body = ('0x' + value.slice(4, 132)) as Hex
  const owner = BigInt(body.slice(0, 66))
  if (owner <= 0n || owner >= field || keccak256(body).slice(2, 10) !== value.slice(132)) return false
  const key = hexToBytes(('0x' + body.slice(66)) as Hex)
  let x = 0n
  for (let i = 31; i >= 0; i--) x = (x << 8n) + BigInt(key[i])
  if (x >= (1n << 255n) - 19n) return false
  try {
    x25519.getSharedSecret(new Uint8Array(32).fill(1), key)
    return true
  } catch {
    return false
  }
}
export async function verifyListing(
  row: Listing,
  chain: number,
  deploy: Hex,
  now = Date.now(),
  origin = location.origin,
) {
  if (
    !row ||
    Object.keys(row).sort().join(',') !== 'address,chain,deploy,issued,recipient,signature' ||
    ![31337, bscMainnet.id].includes(chain) ||
    row.chain !== chain ||
    row.deploy !== deploy ||
    !/^0x[a-f0-9]{64}$/.test(deploy) ||
    deploy === zeroHash ||
    typeof row.address !== 'string' ||
    !isAddress(row.address) ||
    row.address === zeroAddress ||
    getAddress(row.address) !== row.address ||
    typeof row.recipient !== 'string' ||
    (row.recipient !== '' && !validRecipient(row.recipient)) ||
    !Number.isSafeInteger(row.issued) ||
    row.issued > now + 30000 ||
    now >= row.issued + listingLifetime ||
    typeof row.signature !== 'string' ||
    !/^0x[a-f0-9]{130}$/i.test(row.signature) ||
    new URL(origin).origin !== origin ||
    (chain === bscMainnet.id ? !origin.startsWith('https://') : !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  )
    throw Error('Invalid or expired address registration.')
  if (!(await matchesWalletSignature(listingMessage(row, origin), row.signature, row.address)))
    throw Error('Registration signature does not match this address.')
  return row
}
