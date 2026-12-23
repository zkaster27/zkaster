import { bscMainnet } from '../src/bsc.ts'
// Offline accounting. The caller supplies reviewed builder exports and receipts.
// Only aggregate manifests and hashes of replay identifiers enter the journal.
import { DatabaseSync } from 'node:sqlite'
import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  stringToHex,
  zeroAddress,
  zeroHash,
} from 'viem'

export function check(ok, message) {
  if (!ok) throw new Error(message)
}
const digest = (data) => keccak256(stringToHex(JSON.stringify(data)))
export function address(value) {
  check(typeof value === 'string' && isAddress(value) && value !== zeroAddress, 'Invalid or missing address.')
  return getAddress(value)
}
export function hash(value) {
  check(
    typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value) && value !== zeroHash,
    'Invalid or missing evidence hash.',
  )
  return value.toLowerCase()
}
function integer(value, positive = true) {
  check(typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'Use unsigned integer strings.')
  const n = BigInt(value)
  check(n < 2n ** 256n && (!positive || n > 0n), 'Invalid amount or identifier.')
  return n
}
function usdc(value) {
  check(
    typeof value === 'string' && /^(0|[1-9][0-9]{0,71})(\.[0-9]{1,6})?$/.test(value),
    'Use decimal USDC strings up to six places.',
  )
  const [whole, fraction = ''] = value.split('.')
  return integer(whole, false) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
}
function period(value) {
  check(Number.isSafeInteger(value) && value > 0, 'Use Unix milliseconds.')
  return value
}
export function poolId({ token, fee, tickSpacing, hook }) {
  check(
    Number.isInteger(fee) &&
      fee >= 0 &&
      fee < 2 ** 24 &&
      Number.isInteger(tickSpacing) &&
      tickSpacing > 0 &&
      tickSpacing < 2 ** 23,
    'Invalid pool parameters.',
  )
  return keccak256(
    encodeAbiParameters(
      ['address', 'address', 'uint24', 'int24', 'address'].map((type) => ({ type })),
      [zeroAddress, address(token), fee, tickSpacing, address(hook)],
    ),
  )
}
export function pins(input) {
  check(input.chainId === bscMainnet.id, 'Expected BNB Smart Chain.')
  const out = {
    chainId: input.chainId,
    deploymentBlock: integer(input.deploymentBlock).toString(),
    deploymentHash: hash(input.deploymentHash),
  }
  const contracts = ['burner', 'token', 'factory', 'hook', 'router']
  for (const name of [
    ...contracts,
    'exitCollector',
    'builder',
    'builderSettler',
    'keeper',
    'residualRecipient',
  ])
    out[name] = address(input[name])
  check(
    new Set(contracts.map((name) => out[name])).size === contracts.length,
    'Montra and burner contracts must be distinct.',
  )
  out.codeHashes = Object.fromEntries(contracts.map((name) => [name, hash(input.codeHashes?.[name])]))
  out.poolId = hash(input.poolId)
  check(out.poolId === poolId(input), 'Pool ID does not match the pinned native BNB pair.')
  return out
}

function prepare(config, evidence) {
  const scope = digest(config)
  const { sinceMs, untilMs, fills, claim, conversion, bridge } = evidence
  check(
    evidence.chainId === config.chainId && address(evidence.builder) === config.builder,
    'Wrong builder account or chain.',
  )
  check(period(sinceMs) < period(untilMs) && period(claim.timeMs) >= untilMs, 'Invalid fill or claim window.')
  check(
    Array.isArray(fills) && fills.length > 0 && fills.length <= 100000,
    'Missing or oversized fill selection.',
  )
  let total = 0n
  const seen = new Set()
  const rows = fills
    .map((f) => {
      check(
        f.market === 'perps' && f.feeToken === 'USDC' && address(f.builder) === config.builder,
        'Expected perps USDC fills for the pinned builder.',
      )
      check(period(f.time) >= sinceMs && f.time < untilMs, 'Fill outside the batch window.')
      const tid = integer(f.tid, false).toString()
      const oid = integer(f.oid, false).toString()
      const id = digest(['fill', config.chainId, config.builder, tid, oid])
      check(!seen.has(id), 'Duplicate fill.')
      seen.add(id)
      const amount = usdc(f.builderFee)
      check(amount > 0n, 'Missing builder fee.')
      total += amount
      return [id, hash(f.hash), f.time, amount.toString()]
    })
    .sort(([a], [b]) => (a < b ? -1 : 1))
  check(
    usdc(claim.claimedAfter) - usdc(claim.claimedBefore) === total + usdc(claim.otherRewards),
    'Unmatched claim total.',
  )
  check(
    usdc(claim.builderAmount) === total && usdc(conversion.amountIn) === total,
    'Builder revenue must be fully converted.',
  )
  const bnb = integer(conversion.bnbWei)
  check(bnb >= integer(conversion.minimumWei), 'Conversion missed its minimum.')
  check(
    integer(bridge.receivedWei) === bnb && address(bridge.recipient) === config.builderSettler,
    'Unmatched bridge proceeds or settlement destination.',
  )
  const ids = [hash(claim.hash), hash(conversion.hash), hash(bridge.hash)]
  check(
    ids.every((id, i) => ids.indexOf(id) === i),
    'Duplicate source receipt.',
  )
  // Object insertion order is fixed here. No raw object from a caller is hashed.
  const manifest = {
    version: 'stealth-builder-v1',
    scope,
    sinceMs,
    untilMs,
    fillCount: rows.length,
    fillsDigest: digest(rows),
    claimTimeMs: claim.timeMs,
    claimHash: ids[0],
    conversionHash: ids[1],
    bridgeHash: ids[2],
    claimedBeforeMicro: usdc(claim.claimedBefore).toString(),
    claimedAfterMicro: usdc(claim.claimedAfter).toString(),
    otherRewardsMicro: usdc(claim.otherRewards).toString(),
    builderMicro: total.toString(),
    minimumWei: integer(conversion.minimumWei).toString(),
    bnbWei: bnb.toString(),
    // Operational costs are reported separately and cannot reduce the credited amounts.
    costMicro: usdc(conversion.separateCostUSDC).toString(),
    costWei: integer(bridge.separateCostWei, false).toString(),
  }
  const batchId = digest(manifest)
  return { batchId, manifest, refs: [...seen, ...ids.map((id) => digest(['receipt', config.chainId, id]))] }
}

export function prepareClaim(settings, evidence) {
  const { batchId, manifest } = prepare(pins(settings), evidence)
  return { batchId, manifest }
}

export function openRevenueJournal(settings, file = ':memory:', readOnly = false) {
  const config = pins(settings)
  const scope = digest(config)
  const db = new DatabaseSync(file, { readOnly })
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON')
    if (!readOnly) {
      db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS revenue_config (id INTEGER PRIMARY KEY, scope TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS revenue_claims (id TEXT PRIMARY KEY, manifest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS revenue_refs (ref TEXT PRIMARY KEY, id TEXT NOT NULL REFERENCES revenue_claims(id));`)
      db.prepare('INSERT OR IGNORE INTO revenue_config VALUES(1,?)').run(scope)
    }
    check(
      db.prepare('SELECT scope FROM revenue_config WHERE id=1').get()?.scope === scope,
      'Journal belongs to a different configuration.',
    )
    const list = () => {
      const rows = db.prepare('SELECT id,manifest FROM revenue_claims ORDER BY id').all()
      return rows.map(({ id, manifest: json }) => {
        const manifest = JSON.parse(json)
        check(manifest.scope === scope && digest(manifest) === id, 'Invalid saved manifest.')
        return { batchId: id, manifest }
      })
    }
    function record(evidence) {
      check(!readOnly, 'Journal is read-only.')
      const { manifest, batchId, refs } = prepare(config, evidence)
      db.exec('BEGIN IMMEDIATE')
      try {
        const saved = db.prepare('SELECT manifest FROM revenue_claims WHERE id=?').get(batchId)
        if (saved) check(saved.manifest === JSON.stringify(manifest), 'Invalid saved manifest.')
        else {
          for (const { manifest: other } of list()) {
            check(
              BigInt(manifest.claimedBeforeMicro) >= BigInt(other.claimedAfterMicro) ||
                BigInt(manifest.claimedAfterMicro) <= BigInt(other.claimedBeforeMicro),
              'Claimed reward counters overlap a previous batch.',
            )
          }
          db.prepare('INSERT INTO revenue_claims VALUES(?,?)').run(batchId, JSON.stringify(manifest))
          const mark = db.prepare('INSERT OR IGNORE INTO revenue_refs VALUES(?,?)')
          for (const ref of refs)
            check(
              mark.run(ref, batchId).changes === 1,
              'Fill or source receipt already used in a different batch.',
            )
        }
        db.exec('COMMIT')
        return { batchId, manifest, inserted: !saved }
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    }
    return { record, list, scope, close: () => db.close() }
  } catch (e) {
    db.close()
    throw e
  }
}
