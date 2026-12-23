import type { Hex } from 'viem'

export const format = 'stealth-private-wallet'
export const version = 3
export type Envelope = { format: string; version: number; salt: Hex; iv: Hex; encrypted: Hex }
const validHex = (hex: unknown, length: number) =>
  typeof hex === 'string' && hex.length === length * 2 + 2 && /^0x[a-f0-9]+$/.test(hex)
export function readEnvelope(raw: string): Envelope {
  try {
    if (raw.length > 2048) throw Error()
    const e = JSON.parse(raw)
    if (
      Object.keys(e).sort().join(',') !== 'encrypted,format,iv,salt,version' ||
      e.format !== format ||
      e.version !== version ||
      !validHex(e.salt, 16) ||
      !validHex(e.iv, 12) ||
      !validHex(e.encrypted, 80)
    )
      throw Error()
    return e
  } catch {
    throw Error('Choose a valid blindside private wallet backup file.')
  }
}
