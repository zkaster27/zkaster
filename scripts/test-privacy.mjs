// Offline checks of release pins, a real signed opt-in directory, API and persistence.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { x25519 } from '@noble/curves/ed25519.js'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { bytesToHex, concatHex, keccak256, numberToHex, stringToHex } from 'viem'
import { randomBytes } from 'node:crypto'
import { composeManifest, preserveListedVaults } from './bind-vault.mjs'
import { parseManifest } from '../src/privacy/manifest.ts'
import { listingLifetime, listingMessage, verifyListing } from '../src/privacy/listing.ts'
import { createPrivacy, privacyOptions } from '../server/privacy.mjs'
import { api } from '../server/api.mjs'

const wallet = () => privateKeyToAccount(generatePrivateKey())
const hash = (word) => keccak256(stringToHex(word))
const pin = { bytes: 123, sha256: 'e'.repeat(64) },
  reviewer = wallet(),
  signer = wallet(),
  relay = wallet()
const ceremony = {
  transcriptHash: hash('transcript'),
  circuitHash: hash('circuit'),
  verifierHash: hash('verifier'),
  artifacts: { wasm: pin, vkey: pin, zkey: pin },
}
const plan = {
  stage: 'vault',
  chainId: 56,
  expectedAddress: wallet().address,
  deployer: wallet().address,
  verifier: { address: wallet().address },
  reviewHash: hash('review'),
  asset: null,
  exitBps: 0,
  collector: null,
}
const candidate = { plan, creationInputHash: hash('creation'), runtimeHash: hash('runtime') }
const receipt = { blockNumber: 1n, transactionHash: hash('deploy'), blockHash: hash('block') }
const raw = composeManifest(ceremony, [{ candidate, receipt }], reviewer.address, relay.address)
const manifest = parseManifest(raw),
  [v] = manifest.vaults
assert.equal(v.chainId, 56)
assert.deepEqual(v.asset, { symbol: 'BNB', decimals: 18 })
assert.throws(() => parseManifest({ ...raw, chainId: 97 }))
assert.throws(() =>
  parseManifest({ ...raw, vaults: [{ ...raw.vaults[0], asset: { symbol: 'ETH', decimals: 18 } }] }),
)
assert.equal(v.deployedBlock, 1n)
assert.equal(v.address, plan.expectedAddress)
assert.throws(() => parseManifest(raw, true))
assert.throws(() => parseManifest({ ...raw, vaults: [raw.vaults[0], raw.vaults[0]] }))
assert.throws(() =>
  parseManifest({ ...raw, artifacts: { ...raw.artifacts, vkey: { ...pin, bytes: 90000 } } }),
)
assert.throws(() => parseManifest({ ...raw, vaults: [{ ...raw.vaults[0], exitBps: 1 }] }))
assert.throws(() => composeManifest(ceremony, [{ candidate, receipt }], reviewer.address, plan.deployer))
assert.throws(() => preserveListedVaults(raw, { chainId: 56, version: 1, vaults: [] }))
assert.throws(() =>
  preserveListedVaults(raw, { ...raw, vaults: [{ ...raw.vaults[0], address: wallet().address }] }),
)
preserveListedVaults(raw, structuredClone(raw))
assert.throws(() => privacyOptions({ STEALTH_PRIVACY_RELAY_KEY: 'invalid' }))
const standbyKey = generatePrivateKey()
const standby = {
  STEALTH_PRIVACY_RELAY_MODE: 'standby',
  STEALTH_PRIVACY_RELAY_ADDRESS: privateKeyToAccount(standbyKey).address,
  STEALTH_PRIVACY_RELAY_KEY: standbyKey,
}
assert.equal(privacyOptions(standby)?.account, undefined)
assert.throws(() => privacyOptions({ ...standby, STEALTH_PRIVACY_RELAY_MODE: 'active' }))
assert.throws(() => privacyOptions({ ...standby, STEALTH_PRIVACY_RELAY_MODE: 'unknown' }))
assert.throws(() => privacyOptions({ ...standby, STEALTH_PRIVACY_RELAY_MODE: undefined }))
assert.throws(() => privacyOptions({ ...standby, STEALTH_PRIVACY_RELAY_KEY: undefined }))
assert.throws(() => privacyOptions({ ...standby, STEALTH_PRIVACY_RELAY_ADDRESS: signer.address }))
assert.throws(() => privacyOptions({ ...standby, STEALTH_RELAY_KEY: standbyKey }))
assert.throws(() => privacyOptions({ STEALTH_PRIVACY_RELAY_KEY: standbyKey }))
console.log('Standby validates a dedicated address without activating a relay signer.')
const origin = 'https://stealth.example'
const folder = await mkdtemp(join(tmpdir(), 'stealth-listings-'))
let clock = Date.now()
const options = { manifest, origin, folder, now: () => clock }
let service
const data = concatHex([numberToHex(1289n, { size: 32 }), bytesToHex(x25519.getPublicKey(randomBytes(32)))])
const recipient = 'st3_' + data.slice(2) + keccak256(data).slice(2, 10)
const body = { address: signer.address, deploy: v.deploy, chain: 56, recipient, issued: clock }
async function signed(body, host = origin, account = signer) {
  const message = listingMessage(body, host)
  assert.match(message, /^blindside \| (Publish|Remove) my receiving address\n/)
  return { ...body, signature: await account.signMessage({ message }) }
}
const query = { deploy: v.deploy, address: body.address }
const listing = await signed(body)
let server
try {
  assert.throws(() => createPrivacy({ ...options, origin: 'http://127.0.0.1:5555' }))
  assert.throws(() => createPrivacy({ ...options, account: signer, perTransaction: 1n, perDay: 10n }))
  assert.throws(() => createPrivacy({ ...options, account: relay, perTransaction: 20n, perDay: 10n }))
  service = createPrivacy(options)
  assert.equal(service.status().relay, false)
  assert.equal(service.status().directory, true)
  const request = (action, payload) => service.request(action, payload)
  // A status GET must not wait on the RPC or sign while a receipt is pending.
  const pending = new DatabaseSync(join(folder, 'privacy-bsc-v1.sqlite'))
  let probes = 0
  const check = createPrivacy({
    ...options,
    account: relay,
    perTransaction: 1n,
    perDay: 10n,
    client: {
      getTransactionReceipt: async () => {
        probes++
        throw Error('RPC offline')
      },
    },
  })
  try {
    pending
      .prepare('INSERT INTO sponsored VALUES(?,?,?,?,?,?,1,?)')
      .run('fixture', relay.address, 0, hash('pending'), clock, '1', '0x')
    const statuses = await Promise.all(Array.from({ length: 10 }, () => check.availability()))
    assert.ok(statuses.every((s) => s.relayBusy && !s.relay))
    assert.equal(probes, 0)
  } finally {
    pending.prepare("DELETE FROM sponsored WHERE id='fixture'").run()
    pending.close()
    check.close()
  }
  const previous = { ...body, issued: clock - 1000 }
  const legacyMessage = listingMessage(previous, origin).replace(/^blindside \| /, 'Stealth | ')
  const legacy = { ...previous, signature: await signer.signMessage({ message: legacyMessage }) }
  assert.deepEqual(await request('directory', legacy), { saved: true })
  service.close()
  service = createPrivacy(options)
  const saved = (await request('lookup', query)).listing
  assert.deepEqual(await verifyListing(saved, v.chainId, v.deploy, clock, origin), legacy)
  await assert.rejects(verifyListing(saved, v.chainId, v.deploy, clock, 'https://different.example'))
  await assert.rejects(verifyListing(saved, v.chainId, v.deploy, saved.issued + listingLifetime, origin))
  await assert.rejects(request('directory', { ...legacy, issued: clock }))
  await assert.rejects(request('directory', { ...legacy, recipient: '' }))
  console.log('Legacy directory signatures survive restart with the same origin, expiry and replay checks.')
  await assert.rejects(request('directory', await signed(body, 'https://different.example')))
  await assert.rejects(request('directory', await signed(body, origin, wallet())))
  await assert.rejects(request('directory', await signed({ ...body, issued: clock - 2 * listingLifetime })))
  await assert.rejects(request('directory', await signed({ ...body, deploy: hash('wrong') })))
  await assert.rejects(
    request('directory', await signed({ ...body, recipient: recipient.slice(0, -10) + '0000000000' })),
  )
  await assert.rejects(request('directory', { ...listing, extra: 1 }))
  assert.deepEqual(await request('directory', listing), { saved: true })
  const alt = 'https://alternate.example'
  const altListing = await signed(body, alt)
  assert.deepEqual(await service.request('lookup', query, alt), { listing: null })
  assert.deepEqual(await service.request('directory', altListing, alt), { saved: true })
  assert.deepEqual(await service.request('lookup', query, alt), { listing: altListing })
  await assert.rejects(request('directory', listing))
  service.close()
  service = createPrivacy(options)
  assert.deepEqual(await request('lookup', query), { listing })
  assert.deepEqual(await request('lookup', { ...query, address: wallet().address }), { listing: null })
  await assert.rejects(request('lookup', { deploy: v.deploy }))
  await assert.rejects(request('relay', { vault: v.address, data: '0x' }))
  await assert.rejects(request('relay', { vault: v.address, data: '0x095ea7b3' }))
  await assert.rejects(request('receipt', { vault: v.address, data: '0xdeadbeef' }))
  clock += 1000
  const removed = await signed({ ...body, issued: clock, recipient: '' })
  assert.deepEqual(await request('directory', removed), { saved: true })
  assert.deepEqual(await service.request('lookup', query, alt), { listing: altListing })
  assert.deepEqual(await request('lookup', query), { listing: null })
  await assert.rejects(request('directory', listing))
  clock += 1000
  await request('directory', await signed({ ...body, issued: clock }))
  clock += listingLifetime
  assert.deepEqual(await request('lookup', query), { listing: null })
  server = createServer(api({ origin, privacy: service }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/stealth/privacy/'
  const call = (host, payload = query) =>
    fetch(endpoint + 'lookup', {
      method: 'POST',
      headers: { ...(host ? { Origin: host } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  const [status, other, good, missing, large] = await Promise.all([
    fetch(endpoint + 'status'),
    call('https://different.example'),
    call(origin),
    call(),
    call(origin, '1'.repeat(4700)),
  ])
  assert.equal(status.status, 200)
  assert.deepEqual((await status.json()).deployments, [v.deploy])
  assert.equal(status.headers.get('cache-control'), 'no-store')
  assert.equal(other.status, 403)
  assert.equal(missing.status, 403)
  assert.equal(large.status, 413)
  assert.equal(good.status, 200)
  assert.deepEqual(await good.json(), { listing: null })
  console.log(
    'Release policy, opt-in address storage, removal, expiry, replay, persistence and same-origin API passed.',
  )
} finally {
  server?.close()
  service?.close()
  await rm(folder, { recursive: true, force: true })
}
