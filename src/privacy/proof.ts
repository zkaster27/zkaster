import type { VaultProof, VaultRequest } from './model'
export async function prove(request: VaultRequest, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  let timeout: number | undefined
  let abort: () => void = () => {}
  try {
    return await new Promise<VaultProof>((resolve, reject) => {
      const fail = () =>
        reject(Error('Local proof unavailable. Refresh the balance and check the proof files.'))
      abort = () => reject(Error('Proof cancelled.'))
      signal?.addEventListener('abort', abort, { once: true })
      timeout = window.setTimeout(fail, 120000)
      worker.onerror = worker.onmessageerror = fail
      worker.onmessage = ({ data }) => (data ? resolve(data) : fail())
      worker.postMessage(request)
    })
  } finally {
    window.clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}
