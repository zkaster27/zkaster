// Full offline fee operations against an ephemeral Anvil and test-only market.
// All writes use the isolated 31337 client. BNB Smart Chain metadata is mocked only for reads.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  createClient,
  http,
  publicActions,
  walletActions,
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  keccak256,
  stringToHex,
  zeroAddress,
  zeroHash,
} from 'viem'
import { settings } from './vault-settings.mjs'
import { BNB_EXIT_BPS } from '../contracts/scripts/stealth-plan.mjs'
import { foundry } from 'viem/chains'
import { operator, relayer, env, disposable } from '../contracts/scripts/with-anvil.mjs'
import { bindFees, feeOperations } from './fees-operator.mjs'
import { poolId, openRevenueJournal } from '../server/revenue-claims.mjs'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
execFileSync(
  'forge',
  [
    'build',
    'test/StealthFeesFixture.sol',
    'test/StealthVault.t.sol',
    '--offline',
    '--threads',
    '1',
    '--quiet',
  ],
  { cwd: 'contracts', env: { ...env, RAYON_NUM_THREADS: '1' } },
)
const load = (name, file = name) =>
  JSON.parse(readFileSync('contracts/out/' + file + '.sol/' + name + '.json', 'utf8'))
const fixture = (name) => load('FeeFixture' + name, 'StealthFeesFixture')
const hash = (s) => keccak256(stringToHex(s))
const json = (value) =>
  JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))
const owner = operator.address
const settler = relayer.address
const treasuryWallet = disposable()
const treasury = treasuryWallet.address

// The generic test helper prunes old blocks. Full replay needs state at the
// block before the collector deployment, so keep this in-memory archive.
async function withArchive(action) {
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
      '--color',
      'never',
      '--threads',
      '1',
      '--accounts',
      '0',
      '--fund-accounts',
      owner + ':10',
      settler + ':10',
    ],
    { env, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const closed = new Promise((resolve) => child.once('close', resolve))
  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  const signals = ['exit', 'SIGINT', 'SIGTERM']
  for (const signal of signals) process.once(signal, stop)
  const lines = createInterface({ input: child.stdout })
  let timer
  try {
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Anvil startup timed out.')), 30000)
      child.once('error', reject)
      child.once('close', () => reject(Error('Anvil stopped.')))
      lines.on('line', (line) => {
        const found = line.match(/^Listening on 127\.0\.0\.1:(\d+)$/)
        if (found) resolve(Number(found[1]))
      })
    })
    clearTimeout(timer)
    assert(port > 0 && port <= 65535)
    const client = createClient({
      chain: foundry,
      pollingInterval: 100,
      cacheTime: 0,
      transport: http('http://127.0.0.1:' + port, { retryCount: 0, fetchOptions: { redirect: 'error' } }),
    })
      .extend(publicActions)
      .extend(walletActions)
    assert.equal(await client.getChainId(), 31337)
    await action(client)
  } finally {
    clearTimeout(timer)
    lines.close()
    stop()
    await closed
    for (const signal of signals) process.off(signal, stop)
  }
}
await withArchive(async (client) => {
  async function mine(request) {
    const receipt = await client.waitForTransactionReceipt({ hash: await request, timeout: 30000 })
    assert.equal(receipt.status, 'success')
    return receipt
  }
  async function deploy(artifact, args = []) {
    const { abi, bytecode } = artifact
    const receipt = await mine(
      client.deployContract({ account: operator, abi, bytecode: bytecode.object, args }),
    )
    const address = getAddress(receipt.contractAddress)
    const codeHash = keccak256(await client.getCode({ address }))
    return { address, abi, codeHash, receipt }
  }
  const verifier = await deploy(load('AccountingProof', 'StealthVault.t'))
  const factory = await deploy(fixture('Identity'))
  const hook = await deploy(fixture('Identity'))
  const router = await deploy(fixture('Router'))
  const token = await deploy(fixture('Token'), [factory.address, hook.address, router.address])
  const nth = BigInt(await client.getTransactionCount({ address: owner }))
  const predicted = getContractAddress({ from: owner, nonce: nth + 1n })
  const pool = {
    currency0: zeroAddress,
    currency1: token.address,
    fee: 0x800000,
    tickSpacing: 60,
    hooks: hook.address,
  }
  const burner = await deploy(load('FeeBurner'), [predicted, settler, owner, treasury, router.address, pool])
  const vault = await deploy(load('StealthVault'), [
    verifier.address,
    verifier.codeHash,
    zeroAddress,
    zeroHash,
    burner.address,
    burner.codeHash,
    BNB_EXIT_BPS,
    31337n,
  ])
  assert.equal(vault.address, predicted)
  const contracts = { token, factory, hook, router, burner }
  const config = {
    chainId: 56,
    exitCollector: vault.address,
    builder: disposable().address,
    builderSettler: settler,
    keeper: owner,
    deliveryFrom: owner,
    residualRecipient: treasury,
    maxSlippageBps: 100,
    deploymentBlock: burner.receipt.blockNumber.toString(),
    deploymentHash: burner.receipt.blockHash,
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    codeHashes: {},
  }
  for (const [name, item] of Object.entries(contracts)) {
    config[name] = item.address
    config.codeHashes[name] = item.codeHash
  }
  config.poolId = poolId(config)
  const creation = await client.getTransaction({ hash: vault.receipt.transactionHash })
  const pin = {
    chainId: 56,
    address: vault.address,
    asset: { symbol: 'BNB', decimals: 18 },
    exitBps: BNB_EXIT_BPS,
    deployedBlock: vault.receipt.blockNumber,
    blockHash: vault.receipt.blockHash,
    deploy: vault.receipt.transactionHash,
    creationInputHash: keccak256(creation.input),
    runtimeHash: vault.codeHash,
    verifier: verifier.address,
    verifierHash: verifier.codeHash,
    feeCollector: burner.address,
    collectorHash: burner.codeHash,
  }
  const manifest = { chainId: 56, vaults: [pin] }
  assert.throws(() => bindFees(config, { ...manifest, vaults: [] }), /published release/)
  assert.throws(() => bindFees({ ...config, poolId: hash('other market') }, manifest), /Pool ID/)
  const binding = bindFees(config, manifest)
  const reads = {
    getChainId: async () => 56,
    getBlock: (opts) => client.getBlock(opts.blockTag === 'finalized' ? { blockTag: 'latest' } : opts),
    getTransaction: async (opts) => ({ ...(await client.getTransaction(opts)), chainId: 56 }),
    readContract: async (opts) =>
      opts.functionName === 'deploymentChainId' ? 56n : client.readContract(opts),
    getCode: client.getCode,
    getLogs: client.getLogs,
    getTransactionReceipt: client.getTransactionReceipt,
    getBalance: client.getBalance,
    getTransactionCount: client.getTransactionCount,
    call: client.call,
    estimateGas: client.estimateGas,
    getGasPrice: client.getGasPrice,
  }
  const empty = feeOperations(reads, binding, [])
  await assert.rejects(empty.prepare({ action: 'forward', sender: owner }), /no accrued/)
  await assert.rejects(feeOperations(client, binding, []).status())
  await assert.rejects(
    feeOperations(
      { ...reads, getCode: (opts) => (opts.address === token.address ? '0x00' : reads.getCode(opts)) },
      binding,
      [],
    ).status(),
    /Code mismatch/,
  )
  async function transact(s, data) {
    const a = [BigInt(keccak256(encodeAbiParameters([{ type: 'uint256[9]' }], [s]))), 0n]
    await mine(
      client.writeContract({
        account: operator,
        address: vault.address,
        abi: vault.abi,
        functionName: 'transact',
        args: [
          a,
          [
            [0n, 0n],
            [0n, 0n],
          ],
          [0n, 0n],
          s,
          '0x',
          data,
        ],
        value: s[7],
      }),
    )
  }
  const read = (functionName, args = []) =>
    client.readContract({ address: vault.address, abi: vault.abi, functionName, args })
  const ctx = (encrypted) => read('contextFor', [owner, '0x', encrypted])
  const encrypted = '0x' + '11'.repeat(136)
  const unit = 10n ** 18n
  assert.deepEqual(await read('previewExit', [1000n * unit]), [5n * unit, 995n * unit])
  const gross = 2000600n
  await transact([0n, 0n, 0n, 4n, 0n, 0n, await ctx(encrypted), gross, 0n], encrypted)
  await transact(
    [await read('root'), 5n, 0n, 0n, gross, BigInt(settler), await ctx('0x0032'), 0n, 0n],
    '0x0032',
  )
  assert.equal((await empty.status()).current.pendingFees, 10003n)
  const run = async (ops, request) => {
    const plan = json(await ops.prepare(request))
    const tx = plan.unsigned
    assert.equal(tx.chainId, 56)
    assert.equal(await client.getChainId(), 31337)
    const receipt = await mine(
      client.sendTransaction({
        account: tx.from === settler ? relayer : operator,
        to: tx.to,
        nonce: tx.nonce,
        data: tx.data,
        value: BigInt(tx.value),
      }),
    )
    const result = await ops.verify(plan, receipt.transactionHash)
    return { plan, result, receipt }
  }
  const f = await run(empty, { action: 'forward', sender: owner })
  assert.deepEqual(f.result.result, {
    sentWei: 10003n,
    buybackWei: 5002n,
    residualWei: 5001n,
    changedSincePreparation: false,
  })
  await assert.rejects(
    empty.verify({ ...f.plan, unsigned: { ...f.plan.unsigned, value: '0x1' } }, f.receipt.transactionHash),
    /prepared transaction/,
  )
  await assert.rejects(empty.verify(f.plan, vault.receipt.transactionHash))
  const funding = await mine(client.sendTransaction({ account: operator, to: settler, value: 10000n }))
  const evidence = {
    chainId: 56,
    builder: config.builder,
    sinceMs: 1000,
    untilMs: 2000,
    fills: [
      {
        time: 1234,
        market: 'perps',
        feeToken: 'USDC',
        builder: config.builder,
        tid: '7',
        oid: '8',
        builderFee: '1.75',
        hash: hash('fill'),
      },
    ],
    claim: {
      timeMs: 2200,
      hash: hash('claim'),
      claimedBefore: '1',
      claimedAfter: '2.8',
      builderAmount: '1.75',
      otherRewards: '0.05',
    },
    conversion: {
      hash: hash('conversion'),
      amountIn: '1.75',
      bnbWei: '10000',
      minimumWei: '9900',
      separateCostUSDC: '0.01',
    },
    bridge: { hash: funding.transactionHash, recipient: settler, receivedWei: '10000', separateCostWei: '4' },
  }
  const journal = openRevenueJournal(config)
  try {
    const { batchId } = journal.record(evidence)
    const claims = journal.list()
    const ops = feeOperations(reads, binding, claims)
    const credit = { action: 'settle', sender: settler, batchId }
    await assert.rejects(empty.prepare(credit), /recorded builder/)
    await assert.rejects(ops.prepare({ ...credit, sender: owner }), /builder settler/)
    await assert.rejects(
      feeOperations(reads, { ...binding, deliveryFrom: treasury }, claims).prepare(credit),
      /delivery/,
    )
    assert.equal((await run(ops, credit)).result.result.buybackWei, 10000n)
    await assert.rejects(ops.prepare(credit), /already credited/)
    const block = await reads.getBlock({ blockTag: 'latest' })
    const quote = {
      chainId: 56,
      poolId: config.poolId,
      amountInWei: '15002',
      tokensOut: '105014',
      slippageBps: 100,
      deadline: Number(block.timestamp) + 240,
      block: String(block.number),
      hash: block.hash,
      evidenceHash: hash('quote'),
    }
    const burn = { action: 'burn', sender: owner, exitWei: '5002', builderWei: '10000', quote }
    await assert.rejects(ops.prepare({ ...burn, sender: settler }), /keeper/)
    await assert.rejects(ops.prepare({ ...burn, quote: { ...quote, slippageBps: 101 } }), /slippage/)
    await assert.rejects(
      ops.prepare({ ...burn, quote: { ...quote, deadline: Number(block.timestamp) } }),
      /expired/,
    )
    await assert.rejects(ops.prepare({ ...burn, quote: { ...quote, tokensOut: '200000' } }))
    await assert.rejects(ops.prepare({ ...burn, exitWei: '5003', builderWei: '9999' }), /budgets/)
    const b = await run(ops, burn)
    assert.deepEqual(b.result.result, { exitWei: 5002n, builderWei: 10000n, tokensBurned: 105014n })
    const altered = {
      ...reads,
      getTransactionReceipt: async (opt) => {
        const receipt = await reads.getTransactionReceipt(opt)
        return { ...receipt, logs: receipt.logs.filter((l) => getAddress(l.address) !== token.address) }
      },
    }
    await assert.rejects(
      feeOperations(altered, binding, claims).verify(b.plan, b.receipt.transactionHash),
      /destruction/,
    )
    const residual = await run(ops, { action: 'residual', sender: owner })
    assert.equal(residual.result.result.amountWei, 5001n)
    assert.equal(await client.getBalance({ address: treasury }), 5001n)
    const end = await ops.status()
    assert.equal(end.confirmed.collectorBalance + end.confirmed.vaultBalance, 0n)
    const summary = await ops.audit()
    assert.equal(summary.verifiedBuilderDeliveryWei, 10000n)
    assert.equal(summary.token.burned, 105014n)
    assert.equal(summary.receipts.length, 1)
    assert.deepEqual(summary.exits, {
      gross,
      assessed: 10003n,
      delivered: 1990597n,
      forwarded: 10003n,
      pending: 0n,
    })
    const initial = await settings(reads, pin)
    assert.equal(initial.exitBps, 50)
    assert.equal(initial.admin, treasury)
    const changed = {
      ...initial,
      exitBps: 75,
      treasury: disposable().address,
      settlement: disposable().address,
      buyback: disposable().address,
    }
    const { unsigned } = await settings(reads, pin, changed)
    await mine(client.sendTransaction({ account: operator, to: treasury, value: 10n ** 18n }))
    await mine(client.sendTransaction({ account: treasuryWallet, to: unsigned.to, data: unsigned.data }))
    assert.deepEqual(await settings(reads, pin), { ...changed, revision: '1' })
    await assert.rejects(settings(reads, pin, initial), /stale/)
    const updated = feeOperations(
      reads,
      bindFees(
        {
          ...config,
          residualRecipient: changed.treasury,
          builderSettler: changed.settlement,
          keeper: changed.buyback,
        },
        manifest,
      ),
      claims,
    )
    assert.equal((await updated.status()).exitBps, 75)
    assert.deepEqual((await updated.audit()).exits, summary.exits)
    console.log(
      'Verified gross BNB exit, odd-wei carry, delivery evidence, full builder credit, budgeted buyback, burn, treasury and finalized replay.',
    )
  } finally {
    journal.close()
  }
})
