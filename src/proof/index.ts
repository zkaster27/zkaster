import { checkSpend, isReceipt } from './model'
import type { Note, Request, Spend } from './model'

export { createNote, isReceipt } from './model'
export type { Note, Receipt, Spend } from './model'

async function execute(request: Request): Promise<Spend | boolean> {
  if (import.meta.env.SSR) return (await import('./engine')).run(request)
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  let timeout: number | undefined
  try {
    return await new Promise<Spend | boolean>((resolve, reject) => {
      timeout = window.setTimeout(
        () => reject(new Error('The local proof timed out. Please try again.')),
        90_000,
      )
      worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.result))
      worker.onerror = () => reject(new Error('The local proof worker could not start.'))
      worker.onmessageerror = () => reject(new Error('Could not read the local proof result.'))
      worker.postMessage(request)
    })
  } finally {
    window.clearTimeout(timeout)
    worker.terminate()
  }
}

export async function proveSpend(note: Note, amount: bigint, recipient: string): Promise<Spend> {
  checkSpend(note, amount, recipient)
  const path = import.meta.env.SSR
    ? 'public/proofs/'
    : new URL(import.meta.env.BASE_URL + 'proofs/', window.location.href).href
  const response = await execute({ kind: 'spend', note, amount, recipient, path })
  if (typeof response === 'boolean') throw new Error('Invalid response from prover.')
  return response
}

/** Verifies a mathematical statement against the demo key, not chain settlement. */
export async function verifyReceipt(value: unknown): Promise<boolean> {
  if (!isReceipt(value)) return false
  return (await execute({ kind: 'verify', receipt: value })) === true
}
