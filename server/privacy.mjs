import { bscMainnet } from '../src/bsc.ts'
import { pacedRpc } from '../src/privacy/rpc.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, getAddress, http, isAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import settings from '../src/privacy/config.json' with { type: 'json' }
import { parseManifest } from '../src/privacy/manifest.ts'
import { listingLifetime, verifyListing } from '../src/privacy/listing.ts'
import { SettlementError } from './service-error.mjs'
import { createRelay } from './privacy-relay.mjs'

function invalid() {
  throw new SettlementError(400, 'Invalid or expired receiving address.')
}
function signerOptions(env, manifest) {
  const key = env.STEALTH_PRIVACY_RELAY_KEY
  const mode = env.STEALTH_PRIVACY_RELAY_MODE
  const expected = env.STEALTH_PRIVACY_RELAY_ADDRESS
  if (mode !== undefined || expected !== undefined) {
    if (!['standby', 'active'].includes(mode) || !key || !expected || !isAddress(expected))
      throw Error('Incomplete relay configuration.')
  }
  if (!key) return {}
  function wei(value) {
    if (!/^[1-9][0-9]{0,76}$/.test(value ?? '')) throw Error('Set the relay gas budgets in wei.')
    return BigInt(value)
  }
  if (
    !/^0x[a-f0-9]{64}$/i.test(key) ||
    key.replace(/^0x/i, '').toLowerCase() === env.STEALTH_RELAY_KEY?.replace(/^0x/i, '').toLowerCase()
  )
    throw Error('A separate dedicated relay signer is required.')
  const account = privateKeyToAccount(key)
  if (expected && getAddress(expected) !== account.address) throw Error('Unexpected relay wallet.')
  // A pre-provisioned wallet may be verified before the vault exists. In
  // standby the signer never reaches the directory, relay or poller.
  if (mode === 'standby') return {}
  if (!manifest.vaults.length) throw Error('No verified privacy release.')
  if (account.address !== manifest.relayAddress) throw Error('Unexpected release relay wallet.')
  return {
    account,
    perTransaction: wei(env.STEALTH_PRIVACY_MAX_GAS_WEI),
    perDay: wei(env.STEALTH_PRIVACY_DAILY_GAS_WEI),
  }
}
export function privacyOptions(env) {
  const manifest = parseManifest(settings)
  const signer = signerOptions(env, manifest)
  if (!manifest.vaults.length) return
  return { manifest, client: bscReader(), ...signer }
}

export function bscReader() {
  return createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(bscMainnet.rpc, {
      fetchFn: pacedRpc(),
      retryCount: 0,
      timeout: 12000,
      fetchOptions: { redirect: 'error' },
      batch: { wait: 5, batchSize: 4 },
    }),
  })
}

export function createPrivacy({
  origin,
  folder,
  manifest,
  client,
  account,
  perTransaction,
  perDay,
  now = Date.now,
}) {
  if (
    !folder ||
    !origin ||
    !manifest.vaults.length ||
    new URL(origin).origin !== origin ||
    !(manifest.chainId === bscMainnet.id
      ? origin.startsWith('https://')
      : manifest.chainId === 31337 && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  )
    throw Error('Invalid vault service origin or storage.')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(folder, 'privacy-bsc-v1.sqlite'), { timeout: 5000 })
  try {
    db.exec(`PRAGMA journal_mode=WAL;
   PRAGMA synchronous=FULL;
   PRAGMA trusted_schema=OFF;
   PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS listings (
    deploy TEXT NOT NULL, address TEXT NOT NULL, issued INTEGER NOT NULL,
    document TEXT NOT NULL, PRIMARY KEY (deploy,address)
   ) STRICT;
   CREATE INDEX IF NOT EXISTS by_issue ON listings(issued);`)
    const clean = db.prepare('DELETE FROM listings WHERE issued<=?')
    const lookup = db.prepare('SELECT document FROM listings WHERE deploy=? AND address=? AND issued>?')
    const save = db.prepare(`INSERT INTO listings VALUES (?,?,?,?)
    ON CONFLICT(deploy,address) DO UPDATE SET issued=excluded.issued,document=excluded.document
    WHERE excluded.issued>listings.issued`)
    const relay = createRelay({ db, client, account, manifest, perTransaction, perDay, now })
    let next = 0
    function cleanup() {
      if (next > now()) return
      clean.run(now() - listingLifetime)
      next = now() + 60000
    }
    // Reconcile on the service clock, never on a wallet page request. Check
    // receipts while pending and retain the existing 15s retry cadence.
    let ticks = 0
    const timer = setInterval(() => {
      try {
        cleanup()
        const retry = ++ticks % 5 === 0
        if (relay.waiting()) void relay.tick(retry).catch(() => {})
      } catch {}
    }, 3000)
    timer.unref()
    function status() {
      const enabled = relay.ready()
      return {
        chainId: manifest.chainId,
        transcript: manifest.transcriptHash,
        deployments: manifest.vaults.map((v) => v.deploy),
        directory: true,
        relay: enabled,
        relayBusy: relay.waiting(),
        ...(account ? { address: account.address } : {}),
      }
    }
    async function request(action, body, site = origin) {
      if (action === 'relay' || action === 'receipt') return relay.request(action, body)
      if (action !== 'lookup' && action !== 'directory')
        throw new SettlementError(404, 'Service unavailable.')
      const v = manifest.vaults.find((v) => v.deploy === body?.deploy)
      if (!v) invalid()
      // An address mapping is signed for one website. Partition only directory
      // entries, keeping the same relay and spend history for the vault.
      const listingKey = site === origin ? v.deploy : site + '/' + v.deploy
      cleanup()
      if (action === 'lookup') {
        if (
          Object.keys(body).sort().join(',') !== 'address,deploy' ||
          typeof body.address !== 'string' ||
          !isAddress(body.address)
        )
          invalid()
        const current = lookup.get(listingKey, getAddress(body.address), now() - listingLifetime)
        const listing = current && JSON.parse(current.document)
        return { listing: listing?.recipient ? listing : null }
      }
      const listing = await verifyListing(body, manifest.chainId, v.deploy, now(), site).catch(invalid)
      // A signed removal stays as an unlisted tombstone until all older signatures expire.
      if (!save.run(listingKey, listing.address, listing.issued, JSON.stringify(listing)).changes)
        throw new SettlementError(409, 'A newer registration is already saved.')
      return { saved: true }
    }
    return {
      status,
      availability: status,
      request,
      close() {
        clearInterval(timer)
        db.close()
      },
    }
  } catch (e) {
    db.close()
    throw e
  }
}
