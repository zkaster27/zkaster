// Rehearse the container's static routes and same-origin API with a local Caddy binary.
// Offline. No wallet, provider or network is required.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, writeFile, rm, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createService } from '../server/service.mjs'
import privacy from '../src/privacy/config.json' with { type: 'json' }

const port = 5188
const origin = 'http://127.0.0.1:' + port
const host = '127.0.0.1'
const [config, shell, landing] = await Promise.all([
  readFile('Caddyfile', 'utf8'),
  readFile('dist/index.html', 'utf8'),
  readFile('dist/landing.html', 'utf8'),
])
const folder = await mkdtemp(join(tmpdir(), 'stealth-serving-'))
const service = await createService({ origin, folder })
const http = createServer(service.handler)
let web
try {
  http.listen(0, host)
  await once(http, 'listening')
  const path = join(folder, 'Caddyfile')
  await writeFile(
    path,
    config
      .replace(':{$PORT:8080}', origin)
      .replace('root * /srv', 'bind 127.0.0.1\n\troot * "' + resolve('dist') + '"')
      .replace('127.0.0.1:9090', host + ':' + http.address().port),
  )
  web = spawn(process.env.CADDY || 'caddy', ['run', '--config', path, '--adapter', 'caddyfile'], {
    env: { HOME: folder, PATH: process.env.PATH },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  await once(web, 'spawn')
  const read = (route, opts = {}) =>
    fetch(origin + route, { redirect: 'error', signal: AbortSignal.timeout(3000), ...opts })
  const deadline = Date.now() + 45000
  for (;;) {
    if (web.exitCode !== null || web.signalCode) throw Error('Caddy stopped unexpectedly. Check port 5188.')
    if (Date.now() > deadline) throw Error('Caddy did not become ready on loopback port 5188.')
    const response = await read('/').catch(() => null)
    if (response?.ok && (await response.text()) === landing) break
    await sleep(100)
  }
  for (const path of [
    '/privacy-assets/vault.wasm',
    '/privacy-assets/vault.zkey',
    '/privacy-assets/verification-key.json',
  ]) {
    const file = await read(path)
    assert.equal(file.status, privacy.vaults.length ? 200 : 404, path)
    assert.doesNotMatch(file.headers.get('cache-control') ?? '', /immutable/)
    await file.body?.cancel()
    if (privacy.vaults.length) {
      const name = path.split('/').at(-1)
      const pin = privacy.artifacts[name.endsWith('.json') ? 'vkey' : name.split('.').at(-1)]
      const versioned = await read('/assets/proofs/' + pin.sha256 + '/' + name)
      assert.equal(versioned.status, 200)
      assert.match(versioned.headers.get('cache-control'), /immutable/)
      const bytes = Buffer.from(await versioned.arrayBuffer())
      assert.equal(bytes.length, pin.bytes)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256)
    }
  }
  await Promise.all(
    [
      '/',
      '/app',
      '/contribute',
      '/private',
      '/shield',
      '/send',
      '/receive',
      '/withdraw',
      '/fund-perps',
      '/profile',
      '/wallet',
      '/perps',
      '/activity',
      '/verify',
      '/pay',
      '/settlement',
      '/funding',
    ].map(async (route) => {
      const res = await read(route)
      assert.equal(res.status, 200)
      assert.equal(await res.text(), route === '/' ? landing : shell, route)
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    }),
  )
  assert.match(landing, /href="\/app"/)
  assert.match(landing, /BNB Smart Chain/)
  const csp = (await read('/app')).headers.get('content-security-policy')
  assert.ok(
    csp.includes('https://bsc-dataseed.bnbchain.org') && csp.includes('https://public-bsc.nownodes.io'),
  )
  assert.ok(csp.includes('https://fapi.asterdex.com') && csp.includes('wss://fstream.asterdex.com'))
  const external = await read('/?external', { redirect: 'manual' })
  assert.equal(external.status, 308)
  assert.equal(external.headers.get('location'), '/app?external')
  const health = await read('/api/stealth/health')
  assert.equal(health.status, 200)
  assert.match(health.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await health.json(), { ok: true, venue: 'aster', chainId: 56 })
  const redirect = await read('/mainnet', { redirect: 'manual' })
  assert.equal(redirect.status, 308)
  assert.equal(redirect.headers.get('location'), '/funding')
  for (const path of [
    '/testnet',
    '/testnet/receipt',
    '/testnet/perps',
    '/proofs/spend.wasm',
    '/proofs/spend.zkey',
    '/vaultproofs3/vault.wasm',
    '/api/stealth/status',
    '/api/stealth/directory',
  ]) {
    assert.equal((await read(path)).status, 404)
  }
  const orderResponse = await read('/api/stealth/aster/order')
  assert.match(orderResponse.headers.get('cache-control'), /no-store/)
  assert.equal(orderResponse.status, 404)
  const disabled = await read('/api/stealth/aster/order', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(disabled.status, 404)
  console.log('Pages, redirects, content policy, BSC health and route restrictions passed.')
} finally {
  if (web?.pid && web.exitCode === null && web.signalCode === null) {
    const exit = once(web, 'exit')
    web.kill('SIGTERM')
    await exit
  }
  http.close()
  service.close()
  await rm(folder, { recursive: true, force: true })
}
