import { run } from './engine'
import type { Request } from './model'

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    self.postMessage({ result: await run(data) })
  } catch {
    self.postMessage({ error: 'The local proof could not run. Check your connection and reload the app.' })
  }
}
