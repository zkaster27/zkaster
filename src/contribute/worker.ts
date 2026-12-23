import * as snark from 'snarkjs'
import { keccak256 } from 'viem'
import { zipSync, strToU8 } from 'fflate'
import previous from './round-1.json'

// Use ffjavascript's single-thread fallback inside this dedicated worker.
// This keeps one WASM heap even on phones with many cores.
Object.defineProperty(globalThis, 'Worker', { value: undefined })
const name = 'blindside mobile contribution'
const hex = (b: Uint8Array) => Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('')
const contribute = (
  snark as unknown as {
    zKey: {
      contribute: (
        input: Uint8Array,
        output: { type: string; data: Uint8Array },
        name: string,
        entropy: string,
        logger: object,
      ) => Promise<Uint8Array>
    }
  }
).zKey.contribute
let input: Uint8Array | undefined
self.onmessage = async ({ data }) => {
  try {
    if (data === 'load') {
      const response = await fetch('/ceremony/round-1.zkey', {
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      })
      if (!response.ok) throw Error()
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.length !== 7248918 || keccak256(bytes) !== previous.transcriptHash) throw Error()
      input = bytes
      self.postMessage({ step: 'ready' })
      return
    }
    if (data !== 'start' || !input) throw Error()
    const bytes = input
    input = undefined
    const out = { type: 'mem', data: new Uint8Array(0), initialSize: bytes.length + 4096 }
    const random = crypto.getRandomValues(new Uint8Array(64))
    let digest: Uint8Array
    try {
      digest = await contribute(bytes, out, name, hex(random), {
        debug: (line: string) => {
          if (line.includes('H Section')) self.postMessage({ step: 'finishing' })
        },
        info: () => {},
        warn: () => {},
        error: () => {},
      })
    } finally {
      random.fill(0)
    }
    if (digest.length !== 64 || out.data.length <= bytes.length || out.data.length > bytes.length + 2048)
      throw Error()
    const transcriptHash = keccak256(out.data)
    const record = {
      ...previous,
      contributions: [...previous.contributions, { name, type: 0, hash: hex(digest) }],
      transcriptHash,
    }
    const archive = zipSync(
      { 'round-2.zkey': out.data, 'round-2.json': strToU8(JSON.stringify(record, null, 2) + '\n') },
      { level: 0 },
    )
    self.postMessage({ step: 'done', archive, transcriptHash }, { transfer: [archive.buffer] })
  } catch {
    self.postMessage({ step: 'error' })
  }
}
