// Public GETs only. No wallet access, quotes or transactions.
import assert from 'node:assert/strict'
import { hostedOrigin } from './hosted-origin.mjs'
import release from '../src/privacy/config.json' with { type: 'json' }
import { createHash } from 'node:crypto'

const origin = hostedOrigin(process.argv[2])
async function get(path, status = 200) {
  const response = await fetch(origin + path, {
    redirect: 'manual',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(60000),
  })
  assert.equal(response.status, status, path + ' returned ' + response.status)
  if (path.startsWith('/api/')) assert.match(response.headers.get('cache-control') ?? '', /no-store/)
  const policy = response.headers.get('content-security-policy') ?? ''
  assert.doesNotMatch(policy, /testnet/i)
  return response
}
const json = async (route) => (await get('/api/stealth/' + route)).json()
const [health, alias, home, ...shells] = await Promise.all([
  json('health'),
  get('/mainnet', 308),
  ...[
    '/',
    '/app',
    '/contribute',
    '/private',
    '/shield',
    '/send',
    '/receive',
    '/withdraw',
    '/fund-perps',
    '/activity',
    '/profile',
    '/wallet',
    '/perps',
    '/pay',
    '/verify',
    '/funding',
    '/settlement',
  ].map(async (path) => {
    const r = await get(path)
    assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
    return r.text()
  }),
])
assert.deepEqual(health, { ok: true, venue: 'aster', chainId: 56 })
await get('/api/stealth/aster/order', 404)
assert.match(home, /Aster/)
assert.equal(alias.headers.get('location'), '/funding')
assert.match(home, /href="\/app"/)
assert.match(home, /id="gl"/)
assert.match(home, /BNB Smart Chain/)
assert.ok(shells.every((page) => page === shells[0] && page.includes('id="root"')))
if (release.vaults.length) {
  const status = await json('privacy/status')
  assert.equal(status.chainId, release.chainId)
  assert.equal(status.transcript, release.transcriptHash)
  assert.deepEqual(
    status.deployments,
    release.vaults.map((v) => v.deploy),
  )
  assert.equal(await (await get('/private')).text(), shells[0])
  await Promise.all(
    [
      ['vault.wasm', 'wasm'],
      ['vault.zkey', 'zkey'],
      ['verification-key.json', 'vkey'],
    ].map(async ([name, tag]) => {
      const data = Buffer.from(await (await get('/privacy-assets/' + name)).arrayBuffer())
      assert.equal(data.byteLength, release.artifacts[tag].bytes)
      assert.equal(createHash('sha256').update(data).digest('hex'), release.artifacts[tag].sha256)
    }),
  )
} else {
  await Promise.all(
    [
      '/privacy-assets/vault.zkey',
      '/privacy-assets/vault.wasm',
      '/privacy-assets/verification-key.json',
      '/api/stealth/privacy/status',
    ].map(async (path) => {
      const response = await get(path, 404)
      await response.arrayBuffer()
    }),
  )
}
await Promise.all(
  [
    '/testnet',
    '/testnet/',
    '/testnet/receipt',
    '/testnet/perps',
    '/proofs/spend.wasm',
    '/proofs/spend.zkey',
    '/vaultproofs/vault.wasm',
    '/vaultproofs3/vault.wasm',
    '/api/stealth/status',
    '/api/stealth/directory',
    '/api/stealth/relay',
  ].map(async (path) => {
    const res = await get(path, 404)
    await res.arrayBuffer()
  }),
)
console.log('Hosted pages, funding redirect, Aster and route restrictions passed.')
