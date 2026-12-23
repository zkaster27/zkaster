// Disposable signers and a private in-memory Anvil. No endpoint overrides.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createClient, http, publicActions, walletActions } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { foundry } from 'viem/chains'

export const disposable = () => privateKeyToAccount(generatePrivateKey())
export const operator = disposable()
export const relayer = disposable()
export const env = { PATH: process.env.PATH, HOME: process.env.HOME }

export async function withAnvil(action, { archive = false } = {}) {
  const child = spawn(
    'anvil',
    [
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--chain-id',
      '31337',
      '--no-cors',
      ...(archive ? [] : ['--prune-history']),
      '--color',
      'never',
      '--accounts',
      '0',
      '--fund-accounts',
      operator.address + ':10',
      relayer.address + ':10',
    ],
    { cwd: 'contracts', env, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const closed = new Promise((resolve) => child.once('close', resolve))
  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  process.once('exit', stop)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const output = createInterface({ input: child.stdout })
  let timeout
  try {
    const port = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Anvil startup timed out.')), 10_000)
      child.once('error', reject)
      child.once('close', () => reject(new Error('Anvil exited before listening.')))
      output.on('line', (line) => {
        const match = line.match(/^Listening on 127\.0\.0\.1:(\d+)$/)
        if (match) resolve(Number(match[1]))
      })
    })
    clearTimeout(timeout)
    assert(port > 0 && port <= 65535)
    const client = createClient({
      chain: foundry,
      transport: http('http://127.0.0.1:' + port, { retryCount: 0, fetchOptions: { redirect: 'error' } }),
      pollingInterval: 100,
    })
      .extend(publicActions)
      .extend(walletActions)
    assert.equal(await client.getChainId(), 31337)
    await action(client)
  } finally {
    clearTimeout(timeout)
    output.close()
    stop()
    await closed
    for (const signal of ['exit', 'SIGINT', 'SIGTERM']) process.off(signal, stop)
  }
}
