import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, keccak256, stringToHex, type Hash, type Hex } from 'viem'
import { noteDomain, type AccountKeys } from './keys'
import type { VaultInfo } from './release'
import type { Disclosure } from './links'
import type { Operation } from './planning'

export type Entry = {
  kind: Operation
  amount: string
  data: Hex
  time: number
  fromBlock?: string
  relayed?: boolean
  disclosure?: Disclosure
  hash?: Hash
  fundingId?: string
  forPerps?: boolean
  confirmed?: boolean
}
const seal = (v: VaultInfo, k: AccountKeys) => {
  const context = new TextEncoder().encode(noteDomain(v) + '/activity/' + k.recipient)
  const key = hkdf(sha256, k.view, sha256(context), new TextEncoder().encode('journal'), 32)
  return { id: 'stealth.private.v3.' + keccak256(context), context, key }
}
export function writeHistory(v: VaultInfo, k: AccountKeys, entries: Entry[]) {
  const { id, context, key } = seal(v, k)
  const nonce = crypto.getRandomValues(new Uint8Array(24))
  try {
    const sealed = xchacha20poly1305(key, nonce, context).encrypt(
      hexToBytes(stringToHex(JSON.stringify(entries.slice(0, 50)))),
    )
    localStorage.setItem(id, bytesToHex(new Uint8Array([...nonce, ...sealed])))
    return true
  } catch {
    return false
  } finally {
    key.fill(0)
  }
}
export function readHistory(v: VaultInfo, k: AccountKeys): Entry[] {
  const { id, context, key } = seal(v, k)
  try {
    const raw = localStorage.getItem(id)
    if (!raw || raw.length > 600000 || !/^0x[0-9a-f]+$/.test(raw)) return []
    const data = hexToBytes(raw as Hex)
    const plain = xchacha20poly1305(key, data.subarray(0, 24), context).decrypt(data.subarray(24))
    return JSON.parse(new TextDecoder().decode(plain))
  } catch {
    return []
  } finally {
    key.fill(0)
  }
}
