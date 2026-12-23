import { bytesToHex, hexToBytes, type Hex } from 'viem'
import { generateKeys } from './keys'

import { format, version, readEnvelope, type Envelope } from './envelope'
export { readEnvelope } from './envelope'
const encoder = new TextEncoder()
const bytes = (hex: Hex) => new Uint8Array(hexToBytes(hex))
const context = (e: Envelope) => encoder.encode([format, version, e.salt, e.iv].join('/'))
async function derive(password: string, salt: Hex) {
  if (password.trim().length < 12 || password.length > 256)
    throw Error('Choose a passphrase with 12 to 256 characters.')
  const raw = encoder.encode(password)
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey'])
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: bytes(salt) },
      key,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } finally {
    raw.fill(0)
  }
}
export async function createBackup(password: string) {
  const seed = generateKeys()
  try {
    return await rewrapBackup(seed, password)
  } finally {
    seed.fill(0)
  }
}
export async function rewrapBackup(original: Uint8Array, password: string) {
  if (
    original.length !== 64 ||
    !original.subarray(0, 32).some(Boolean) ||
    !original.subarray(32).some(Boolean)
  )
    throw Error('Invalid wallet backup.')
  const e: Envelope = {
    format,
    version,
    salt: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
    iv: bytesToHex(crypto.getRandomValues(new Uint8Array(12))),
    encrypted: '0x',
  }
  const seed = new Uint8Array(original)
  try {
    const key = await derive(password, e.salt)
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: bytes(e.iv), additionalData: context(e) },
      key,
      seed,
    )
    e.encrypted = bytesToHex(new Uint8Array(sealed))
    return JSON.stringify(e)
  } finally {
    seed.fill(0)
  }
}
export async function unlockBackup(raw: string, password: string) {
  const e = readEnvelope(raw)
  const key = await derive(password, e.salt)
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes(e.iv), additionalData: context(e) },
        key,
        bytes(e.encrypted),
      ),
    )
  } catch {
    throw Error('Could not unlock the backup. Check the file and passphrase.')
  }
}
