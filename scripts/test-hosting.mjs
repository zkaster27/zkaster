import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createService } from '../server/service.mjs'
const origin = 'https://example.test'
assert.throws(() => createService({ origin, additionalOrigin: origin }))
const service = createService({
  origin,
  additionalOrigin: 'https://another.example',
})
const server = createServer(service.handler)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port + '/api/stealth/'
try {
  const response = await fetch(url + 'health')
  assert.deepEqual(await response.json(), { ok: true, venue: 'aster', chainId: 56 })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  for (const route of ['aster/order', 'aster/withdraw', 'aster/deposit', 'markets/order']) {
    for (const method of ['GET', 'POST']) assert.equal((await fetch(url + route, { method })).status, 404)
  }
  assert.equal((await fetch(url + 'health', { headers: { origin: 'https://unknown.example' } })).status, 403)
  console.log('Aster hosting, origin checks and client-only trading verified.')
} finally {
  server.close()
  service.close()
}
