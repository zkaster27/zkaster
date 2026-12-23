import { http, type HttpTransportConfig, type Transport } from 'viem'
import { bscMainnet } from '../bsc.ts'

// Separate transports prevent log queries from being batched with wallet data or submissions.
export function bscTransport(options: HttpTransportConfig): Transport {
  return (config) => {
    const main = http(bscMainnet.rpc, options)(config)
    const events = http(bscMainnet.logsRpc, options)(config)
    return {
      ...main,
      request: (args, opts) =>
        args.method === 'eth_getLogs' ? events.request(args, opts) : main.request(args, opts),
    }
  }
}

// Space requests by RPC operation, including batched calls. Only retry reads
// rejected for throttling. Signed submissions are reconciled by the relay.
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
export function pacedRpc(send: typeof fetch = globalThis.fetch.bind(globalThis)): typeof fetch {
  let queue = Promise.resolve()
  return async (url, init) => {
    if (typeof init?.body !== 'string') return send(url, init)
    const body = JSON.parse(init.body)
    const calls = Array.isArray(body) ? body : [body]
    const readOnly = calls.every((call) =>
      /^(eth_get\w+|eth_chainId|eth_call|eth_estimateGas|eth_gasPrice|eth_blockNumber)$/.test(call.method),
    )
    for (let attempt = 0; ; attempt++) {
      const slot = queue
      queue = slot.then(() => wait(130 * calls.length))
      await slot
      init.signal?.throwIfAborted()
      const response = await send(url, init)
      if (!readOnly || attempt >= 2) return response
      let limited = response.status === 429
      if (response.ok) {
        const reply = await response
          .clone()
          .json()
          .catch(() => null)
        limited = (Array.isArray(reply) ? reply : [reply]).some((v) => v?.error?.code === -32017)
      }
      if (!limited) return response
      const delay = Number(response.headers.get('retry-after')) || 1
      if (delay > 5) return response
      await response.body?.cancel()
      await wait(Math.max(1000 * delay, 1200 * 2 ** attempt))
    }
  }
}
