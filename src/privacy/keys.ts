import { x25519 } from '@noble/curves/ed25519.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, keccak256, numberToHex, type Hex } from 'viem'
import { spendPublicKey, FIELD, noteCommitment, type VaultNote } from './model'
import type { VaultInfo } from './release'

const utf8 = (text: string) => new TextEncoder().encode(text)
const scalarHex = (n: bigint) => numberToHex(n, { size: 32 })
export type AccountKeys = { secret: bigint; view: Uint8Array; recipient: string }

// Independent random seed halves. Derive separate addresses per deployment so
// using a second asset does not reuse the visible address or the spending key.
export function generateKeys() {
  return crypto.getRandomValues(new Uint8Array(64))
}
export function noteDomain(v: VaultInfo) {
  return ['stealth/notes/v3', v.chainId, v.address.toLowerCase(), v.deploy.toLowerCase()].join('/')
}
export function accountKeys(seed: Uint8Array, v: VaultInfo): AccountKeys {
  if (seed.length !== 64 || !seed.subarray(0, 32).some(Boolean) || !seed.subarray(32).some(Boolean))
    throw Error('Invalid wallet backup.')
  const salt = sha256(utf8(noteDomain(v)))
  const spending = hkdf(sha256, seed.subarray(0, 32), salt, utf8('spending'), 31)
  const secret = BigInt(bytesToHex(spending)) + 1n
  spending.fill(0)
  const view = hkdf(sha256, seed.subarray(32), salt, utf8('viewing'), 32)
  const publicPart = (scalarHex(BigInt(spendPublicKey(secret))) +
    bytesToHex(x25519.getPublicKey(view)).slice(2)) as Hex
  return { secret, view, recipient: 'st3_' + publicPart.slice(2) + keccak256(publicPart).slice(2, 10) }
}
export function parseRecipient(input: string) {
  if (typeof input !== 'string' || !/^st3_[0-9a-f]{136}$/.test(input))
    throw Error('Use the private address from Receive.')
  const body = ('0x' + input.slice(4, 132)) as Hex
  const owner = BigInt(body.slice(0, 66))
  const pub = hexToBytes(('0x' + body.slice(66)) as Hex)
  if (owner <= 0n || owner >= FIELD || keccak256(body).slice(2, 10) !== input.slice(132))
    throw Error('Check the private address checksum.')
  try {
    // Reject non-canonical and low-order X25519 public keys before funding.
    if (BigInt(bytesToHex(pub.slice().reverse())) >= (1n << 255n) - 19n) throw Error()
    x25519.getSharedSecret(new Uint8Array(32).fill(1), pub)
  } catch {
    throw Error('The private address has an invalid viewing key.')
  }
  return { owner: owner.toString(), pub }
}
function cipher(
  privateKey: Uint8Array,
  publicKey: Uint8Array,
  nonce: Uint8Array,
  domain: string,
  commitment: bigint,
) {
  const info = utf8(domain + '/' + commitment.toString())
  const shared = x25519.getSharedSecret(privateKey, publicKey)
  try {
    const key = hkdf(sha256, shared, nonce, info, 32)
    return { box: xchacha20poly1305(key, nonce, info), key }
  } finally {
    shared.fill(0)
  }
}
export function sealNote(note: VaultNote, to: string, domain: string): Hex {
  const { owner, pub } = parseRecipient(to)
  if (note.owner !== owner) throw Error('Note owner mismatch.')
  const { secretKey, publicKey } = x25519.keygen()
  const nonce = crypto.getRandomValues(new Uint8Array(24))
  const { box, key } = cipher(secretKey, pub, nonce, domain, noteCommitment(note))
  const plain = hexToBytes((scalarHex(BigInt(note.amount)) + scalarHex(BigInt(note.salt)).slice(2)) as Hex)
  try {
    return bytesToHex(new Uint8Array([...publicKey, ...nonce, ...box.encrypt(plain)]))
  } finally {
    plain.fill(0)
    key.fill(0)
    secretKey.fill(0)
  }
}
export function openNote(
  data: Hex,
  commitment: bigint,
  keys: Pick<AccountKeys, 'view' | 'recipient'>,
  domain: string,
): VaultNote | null {
  if (data.length !== 274) return null
  try {
    const d = hexToBytes(data)
    const { box, key } = cipher(keys.view, d.subarray(0, 32), d.subarray(32, 56), domain, commitment)
    let plain: Uint8Array | undefined
    try {
      plain = box.decrypt(d.subarray(56))
      const note = {
        owner: parseRecipient(keys.recipient).owner,
        amount: BigInt(bytesToHex(plain.subarray(0, 32))).toString(),
        salt: BigInt(bytesToHex(plain.subarray(32))).toString(),
      }
      return noteCommitment(note) === commitment ? note : null
    } finally {
      key.fill(0)
      plain?.fill(0)
    }
  } catch {
    return null
  }
}
