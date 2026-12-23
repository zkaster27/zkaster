// Offline fixtures only. No wallet, funded chain or network access.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAddress, keccak256, toHex, zeroAddress } from 'viem'
import { pins, poolId, prepareClaim, openRevenueJournal } from '../server/revenue-claims.mjs'
import { auditRevenue, reconcile } from '../server/revenue-audit.mjs'
import { auditClient } from '../server/bsc-audit.mjs'
for (const url of ['not a URL', 'http://localhost', 'https://user@example.org', 'https://example.org/#key'])
  assert.throws(() => auditClient(url), /HTTPS BSC archive/)
assert.equal(auditClient('https://archive.example.org/rpc').transport.url, 'https://archive.example.org/rpc')
const address = (i) => getAddress(toHex(i, { size: 20 }))
const hash = (i) => keccak256(toHex(i))
const config = {
  chainId: 56,
  deploymentBlock: '123',
  deploymentHash: hash(123),
  burner: address(1),
  token: address(2),
  factory: address(3),
  router: address(4),
  hook: address(5),
  builder: address(6),
  keeper: address(7),
  exitCollector: address(8),
  builderSettler: address(9),
  residualRecipient: address(10),
  fee: 8388608,
  tickSpacing: 200,
  codeHashes: { burner: hash(1), token: hash(2), factory: hash(3), router: hash(4), hook: hash(5) },
}
config.poolId = poolId(config)
const credited = 1234567890123456789n
const fill = {
  time: 1100,
  market: 'perps',
  feeToken: 'USDC',
  builder: config.builder,
  hash: hash(12),
  oid: '990099009900990099',
}
const evidence = {
  chainId: 56,
  builder: config.builder,
  sinceMs: 1000,
  untilMs: 1200,
  fills: [
    { ...fill, tid: '123456789123456789', builderFee: '0.123456' },
    { ...fill, tid: '123456789123456788', builderFee: '0.9' },
  ],
  claim: {
    timeMs: 1250,
    hash: hash(13),
    claimedBefore: '9',
    claimedAfter: '10.123456',
    builderAmount: '1.023456',
    otherRewards: '0.1',
  },
  conversion: {
    hash: hash(14),
    amountIn: '1.023456',
    bnbWei: String(credited),
    minimumWei: String(credited - 1n),
    separateCostUSDC: '0.02',
  },
  bridge: {
    hash: hash(15),
    receivedWei: String(credited),
    recipient: config.builderSettler,
    separateCostWei: '100000000',
  },
}
const { batchId, manifest } = prepareClaim(config, evidence)
assert.equal(manifest.builderMicro, '1023456')
assert.equal(prepareClaim(config, { ...evidence, fills: [...evidence.fills].reverse() }).batchId, batchId)
for (const patch of [
  { chainId: 1 },
  { poolId: hash(1) },
  { token: config.burner },
  { tickSpacing: 60 },
  { codeHashes: {} },
  { keeper: zeroAddress },
]) {
  assert.throws(() => pins({ ...config, ...patch }))
}
for (const patch of [
  { builder: config.keeper },
  { chainId: 31337 },
  { untilMs: 1100 },
  { fills: [evidence.fills[0], evidence.fills[0]] },
  { claim: { ...evidence.claim, otherRewards: '0' } },
  { conversion: { ...evidence.conversion, minimumWei: String(credited + 1n) } },
  { conversion: { ...evidence.conversion, amountIn: '1.003456' } },
  { bridge: { ...evidence.bridge, receivedWei: String(credited - 1n) } },
  { bridge: { ...evidence.bridge, recipient: config.keeper } },
  ...[
    { feeToken: 'BNB' },
    { builderFee: '0.1234567' },
    { builderFee: 0.123456 },
    { oid: 123 },
    { market: 'spot' },
  ].map((f) => ({ fills: [{ ...evidence.fills[0], ...f }, evidence.fills[1]] })),
])
  assert.throws(() => prepareClaim(config, { ...evidence, ...patch }))
const folder = mkdtempSync(join(tmpdir(), 'stealth-revenue-'))
try {
  const db = join(folder, 'claims.sqlite')
  const configFile = join(folder, 'config.json'),
    claimFile = join(folder, 'claim.json')
  writeFileSync(configFile, JSON.stringify(config))
  writeFileSync(claimFile, JSON.stringify(evidence))
  for (const command of ['init', 'prepare', 'record']) {
    const args = [
      'scripts/revenue.mjs',
      command,
      configFile,
      command === 'init' ? db : claimFile,
      ...(command === 'record' ? [db] : []),
    ]
    const out = spawnSync(process.execPath, args, { encoding: 'utf8', env: { PATH: process.env.PATH } })
    assert.equal(out.status, 0, out.stderr)
    if (command === 'init') assert.equal(JSON.parse(out.stdout).recorded, 0)
    else assert.equal(JSON.parse(out.stdout).batchId, batchId)
    assert.ok(!out.stdout.includes(evidence.fills[0].tid))
  }
  const journal = openRevenueJournal(config, db)
  try {
    assert.equal(journal.record(evidence).inserted, false)
    assert.throws(() => journal.record({ ...evidence, sinceMs: 950 }), /overlap/)
    const fresh = {
      ...evidence,
      fills: evidence.fills.map((f, i) => ({ ...f, tid: String(i + 1) })),
      claim: { ...evidence.claim, hash: hash(21), claimedBefore: '11', claimedAfter: '12.123456' },
      conversion: { ...evidence.conversion, hash: hash(22) },
      bridge: { ...evidence.bridge, hash: hash(23) },
    }
    assert.throws(() => journal.record({ ...fresh, bridge: evidence.bridge }), /already used/)
    assert.throws(() => journal.record({ ...fresh, fills: evidence.fills }), /already used/)
    assert.equal(journal.record(fresh).inserted, true)
    assert.equal(journal.list().length, 2)
  } finally {
    journal.close()
  }
  assert(!readFileSync(db).includes(evidence.fills[0].tid))
  assert.throws(() => openRevenueJournal({ ...config, builder: address(42) }, db), /different configuration/)
  const read = openRevenueJournal(config, db, true)
  const claims = read.list()
  assert.throws(() => read.record(evidence), /read-only/)
  read.close()
  const checkpoint = { block: '1150', hash: hash(1150) }
  const event = (logIndex, eventName, args, tx = logIndex) => ({
    eventName,
    args,
    address: eventName === 'Transfer' ? config.token : config.burner,
    blockHash: hash(124),
    blockNumber: 124n,
    logIndex,
    transactionHash: hash(31 + tx),
  })
  const logs = [
    event(0, 'ExitFeeReceived', { buybackWei: 2n, residualWei: 1n }),
    event(1, 'ExitFeeReceived', { buybackWei: 0n, residualWei: 1n }),
    event(2, 'BuilderRevenueReceived', { batchId, buybackWei: credited }),
    event(3, 'Transfer', { from: config.burner, to: zeroAddress, value: 17n }),
    event(4, 'BoughtAndBurned', { exitWei: 2n, builderWei: credited - 2n, tokensBurned: 17n }, 3),
    event(5, 'ResidualPaid', { recipient: config.residualRecipient, amountWei: 2n }),
    event(6, 'Transfer', { from: config.hook, to: zeroAddress, value: 3n }),
  ]
  const snapshot = { exitBudget: 0n, builderBudget: 2n, residualDue: 0n, totalBurned: 17n, totalSupply: 80n }
  const client = {
    async getChainId() {
      return 56
    },
    async getBlock({ blockNumber }) {
      return { number: blockNumber, hash: hash(Number(blockNumber)) }
    },
    async getCode({ address, blockNumber }) {
      return blockNumber === 122n ? undefined : toHex(Number(BigInt(address)))
    },
    async readContract({ functionName: n, blockNumber }) {
      return n === 'totalSupply' && blockNumber === 122n ? 100n : (snapshot[n] ?? config[n])
    },
    async getLogs({ address, args, fromBlock }) {
      return logs.filter(
        (l) =>
          l.address === address &&
          l.blockNumber >= fromBlock &&
          (!args || (args.from ? l.args.from === args.from : l.args.to === args.to)),
      )
    },
  }
  const result = await auditRevenue(config, claims, checkpoint, client)
  assert.equal(result.pendingCreditWei, credited)
  assert.equal(result.token.burned, 17n)
  assert.equal(result.token.otherBurns, 3n)
  assert.equal(result.collector.builderBudget, 2n)
  assert.equal(result.receipts.length, 1)
  const replay = (entries = logs, state = snapshot) => reconcile(config, claims, entries, 100n, state)
  assert.throws(() => replay(logs.slice(1)), /split/)
  assert.throws(() => replay(logs.filter((l) => l.logIndex !== 3)), /token burn/)
  assert.throws(() => replay(logs, { ...snapshot, totalSupply: 83n }), /supply/)
  assert.throws(() => replay(logs, { ...snapshot, builderBudget: 1n }), /balances/)
  assert.throws(() => replay([...logs, logs[0]]), /Duplicate/)
  for (const [i, patch] of [
    [0, { removed: true }],
    [2, { args: { batchId: hash(90), buybackWei: credited } }],
    [2, { args: { batchId, buybackWei: credited - 1n } }],
    [3, { address: config.hook }],
    [3, { transactionHash: hash(65) }],
    [4, { args: { ...logs[4].args, exitWei: 3n } }],
    [5, { args: { ...logs[5].args, recipient: config.keeper } }],
  ])
    assert.throws(() => replay(logs.map((l) => (l.logIndex === i ? { ...l, ...patch } : l))))
  let reads = 0
  await assert.rejects(
    auditRevenue(config, claims, checkpoint, {
      ...client,
      async getBlock(q) {
        if (q.blockNumber === 1150n && ++reads === 2) return { number: 1150n, hash: hash(999) }
        return client.getBlock(q)
      },
    }),
    /checkpoint/,
  )
  await assert.rejects(
    auditRevenue(config, claims, checkpoint, {
      ...client,
      async getChainId() {
        return 31337
      },
    }),
    /chain/,
  )
  await assert.rejects(
    auditRevenue(config, claims, checkpoint, {
      ...client,
      async getCode(q) {
        return q.blockNumber === 122n ? undefined : '0xff'
      },
    }),
    /bytecode/,
  )
  console.log(
    'Revenue check passed. Claim amounts, partial fills, duplicates across restarts, pool pins, budgets, burn evidence, supply and changed checkpoints verified offline.',
  )
} finally {
  rmSync(folder, { recursive: true, force: true })
}
