import { expect, it, vi } from 'vitest'
import { createPublicClient, zeroAddress } from 'viem'
import { bscTransport, pacedRpc } from '../src/privacy/rpc'
it('backs off on throttled reads and never resubmits a signed transaction', async () => {
  vi.useFakeTimers()
  try {
    const limited = () => Response.json([{ id: 1, error: { code: -32017 } }])
    const send = vi
      .fn()
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(Response.json([{ id: 1, result: '0x2' }]))
      .mockResolvedValueOnce(limited())
    const rpc = pacedRpc(send)
    const read = rpc('https://example.org', { body: JSON.stringify([{ method: 'eth_getCode' }]) })
    await vi.runAllTimersAsync()
    expect(await (await read).json()).toEqual([{ id: 1, result: '0x2' }])
    const write = rpc('https://example.org', { body: JSON.stringify([{ method: 'eth_sendRawTransaction' }]) })
    await vi.runAllTimersAsync()
    expect(await (await write).json()).toEqual([{ id: 1, error: { code: -32017 } }])
    expect(send).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps BSC account reads separate from event queries even when batched', async () => {
  const calls: [string, string][] = []
  const client = createPublicClient({
    transport: bscTransport({
      batch: true,
      retryCount: 0,
      fetchFn: async (url, init) => {
        const body = JSON.parse(String(init?.body))
        return Response.json(
          body.map(({ id, method }: { id: number; method: string }) => {
            calls.push([new URL(String(url)).origin, method])
            return { id, jsonrpc: '2.0', result: method === 'eth_getLogs' ? [] : '0x38' }
          }),
        )
      },
    }),
  })
  await Promise.all([client.getBalance({ address: zeroAddress }), client.getLogs({ address: zeroAddress })])
  expect(calls.sort()).toEqual([
    ['https://bsc-dataseed.bnbchain.org', 'eth_getBalance'],
    ['https://public-bsc.nownodes.io', 'eth_getLogs'],
  ])
})
