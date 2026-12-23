import { manifest } from './bundle'
import type { Pin } from './manifest'
import { bytesToHex } from 'viem'

async function load(name: string, pin: Pin) {
  const base = import.meta.env.DEV ? '/privacy-assets/' : '/assets/proofs/' + pin.sha256 + '/'
  const file = new URL(base + name, location.origin)
  const response = await fetch(file, {
    signal: AbortSignal.timeout(90000),
    credentials: 'omit',
    cache: import.meta.env.DEV ? 'no-store' : 'default',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    mode: 'same-origin',
  })
  if (!response.ok || !response.body) throw Error('Proof file unavailable.')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(pin.bytes)
  let offset = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      if (part.value.byteLength > bytes.length - offset) throw Error('Proof file length mismatch.')
      bytes.set(part.value, offset)
      offset += part.value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const sha = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).slice(2)
  if (offset !== pin.bytes || sha !== pin.sha256) throw Error('Proof file verification failed.')
  return bytes
}
export async function provingAssets() {
  const pins = manifest.artifacts
  if (!pins || !manifest.vaults.length) throw Error('No verified proof release.')
  const [wasm, zkey, key] = await Promise.all([
    load('vault.wasm', pins.wasm),
    load('vault.zkey', pins.zkey),
    load('verification-key.json', pins.vkey),
  ])
  const vkey = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(key))
  if (
    vkey?.protocol !== 'groth16' ||
    vkey?.curve !== 'bn128' ||
    vkey?.nPublic !== 9 ||
    vkey?.IC?.length !== 10
  )
    throw Error('Wrong proving system.')
  return { wasm, zkey, vkey: vkey as object }
}
