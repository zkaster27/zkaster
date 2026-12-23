// Test synthetic plans and the actual compiled contracts using one temporary
// Anvil. No ceremony, user accounts, external RPC or deployed funds are used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAddress, keccak256, stringToHex, zeroAddress } from 'viem'
import { operator, relayer, env, withAnvil } from './with-anvil.mjs'
import { buildStealthVault, readArtifact } from './build-stealth-vault.mjs'
import { checkBeforeSigning, verifyDeployment, verifySignedPlan } from './prepare-stealth-vault.mjs'
import { encodeCandidate, predicted, reviewMessage, validatePlan } from './stealth-plan.mjs'
import { draftVault } from '../../scripts/draft-vault.mjs'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const out = 'output/vault-contract'
mkdirSync(out, { recursive: true })
execFileSync('forge', ['build', 'test/StealthVault.t.sol', '--offline', '--threads', '1', '--quiet'], {
  cwd: 'contracts',
  env: { ...env, RAYON_NUM_THREADS: '1' },
})
const vault = buildStealthVault()
const fee = readArtifact('FeeBurner')
const artifact = (name) =>
  JSON.parse(readFileSync('contracts/out/StealthVault.t.sol/' + name + '.json', 'utf8'))
const proof = artifact('AccountingProof')
const market = artifact('RevenueAsset')
const report = Buffer.from('%PDF-1.4\nSynthetic test fixture only. No audit.')
const hash = (value) => keccak256(stringToHex(value))
const ceremony = {
  circuitHash: hash('local mock circuit'),
  transcriptHash: hash('local mock transcript'),
  verifierRuntime: proof.deployedBytecode.object,
  verifierCreation: proof.bytecode.object,
  verifierHash: keccak256(proof.deployedBytecode.object),
}
const reviewer = relayer.address
const deployer = operator.address
const at = Math.floor(Date.now() / 1000)
const first = {
  stage: 'verifier',
  chainId: 56,
  deployer,
  nonce: 0,
  expectedAddress: predicted(deployer, 0),
  expires: at + 3600,
  reviewHash: keccak256(report),
  circuitHash: ceremony.circuitHash,
  transcriptHash: ceremony.transcriptHash,
  verifierHash: ceremony.verifierHash,
  verifierCreationHash: keccak256(ceremony.verifierCreation),
  vaultRuntimeHash: vault.runtimeHash,
  vaultCreationHash: vault.creationHash,
  verifier: null,
  asset: null,
  exitBps: 0,
  collector: null,
}
const folder = mkdtempSync(join(out, 'local-only-'))
function verifyDraft(plan) {
  const { stage, deployer, expires, verifier, asset, exitBps, collector } = structuredClone(plan)
  if (collector) delete collector.creationHash
  const input = { stage, deployer, expires, verifier, asset, exitBps, collector }
  const args = { input, reviewer, nonce: plan.nonce, at, report, ceremony, vault, collector: fee }
  assert.deepEqual(draftVault(args), { plan, signature: null })
  assert.throws(() => draftVault({ ...args, input: { ...input, nonce: 0 } }), /project inputs/)
  assert.throws(() => draftVault({ ...args, at: expires }), /expiry/)
}
verifyDraft(first)
const signingData = async (plan) => ({
  plan,
  signature: await relayer.signMessage({ message: reviewMessage(plan, reviewer) }),
})
const verify = async (p) => verifySignedPlan(folder, await signingData(p), reviewer, { ceremony, at })
async function suite(client) {
  assert.equal(await client.getChainId(), 31337)
  const mine = async (tx) => {
    const receipt = await client.waitForTransactionReceipt({ hash: await tx, timeout: 30000 })
    assert.equal(receipt.status, 'success')
    return receipt
  }
  const deploy = async (code) => {
    const receipt = await mine(client.sendTransaction({ account: operator, data: code }))
    return { address: getAddress(receipt.contractAddress), transaction: receipt.transactionHash }
  }
  // Mock only read responses for BNB Smart Chain and finality. Every write goes
  // directly to the isolated, unchanged 31337 client. No chain switch.
  const reads = {
    getChainId: async () => 56,
    getBlock: (opts) => client.getBlock(opts.blockTag === 'finalized' ? { blockTag: 'latest' } : opts),
    getTransaction: async (opts) => ({ ...(await client.getTransaction(opts)), chainId: 56 }),
    getCode: client.getCode,
    getTransactionCount: client.getTransactionCount,
    getBalance: client.getBalance,
    getTransactionReceipt: client.getTransactionReceipt,
    readContract: client.readContract,
    estimateGas: client.estimateGas,
    getGasPrice: client.getGasPrice,
    call: client.call,
  }
  const signed = await signingData(first)
  const reportPath = join(folder, 'vault-review.pdf')
  writeFileSync(reportPath, Buffer.from('%PDF-1.4\nOther test fixture.'))
  await assert.rejects(verify(first), /review report/)
  writeFileSync(reportPath, report)
  for (const [change, reason] of [
    [{ chainId: 31337 }, /chain/],
    [{ nonce: 2 }, /deployment address/],
    [{ expires: at }, /expiry/],
    [{ unexpected: 'ignored' }, /plan shape/],
    [{ exitBps: 1 }, /verifier stage/],
    [{ vaultRuntimeHash: hash('other') }, /vault bytecode/],
    [{ verifierCreationHash: hash('other') }, /verifier bytecode/],
    [{ transcriptHash: hash('other') }, /transcriptHash/],
  ])
    await assert.rejects(verify({ ...first, ...change }), reason)
  assert.throws(() => validatePlan(signed, deployer, at), /independent/)
  await assert.rejects(
    verifySignedPlan(folder, { ...signed, signature: null }, reviewer, { at, ceremony }),
    /missing review/,
  )
  await assert.rejects(
    verifySignedPlan(folder, { ...signed, plan: { ...first, expires: first.expires - 1 } }, reviewer, {
      at,
      ceremony,
    }),
    /review signature/,
  )
  const dev = JSON.parse(readFileSync('contracts/out/Vault3Verifier.sol/Groth16Verifier.json', 'utf8'))
  const devHash = keccak256(dev.deployedBytecode.object)
  assert.throws(
    () =>
      encodeCandidate(
        { ...first, verifierHash: devHash },
        { ...ceremony, verifierHash: devHash, verifierRuntime: dev.deployedBytecode.object },
        vault,
      ),
    /development verifier/,
  )
  const verifier = await verify(first)
  assert.equal(verifier.creation, proof.bytecode.object)
  const record = await deploy(proof.bytecode.object)
  assert.equal(first.expectedAddress, record.address)
  await assert.rejects(verifyDeployment(client, verifier, record.transaction), /chain/)
  await verifyDeployment(reads, verifier, record.transaction)
  await assert.rejects(
    verifyDeployment({ ...reads, getCode: async () => '0x00' }, verifier, record.transaction),
    /bytecode/,
  )
  await assert.rejects(
    verifyDeployment(
      {
        ...reads,
        getBlock: async (opts) => (opts.blockTag === 'finalized' ? { number: 0n } : reads.getBlock(opts)),
      },
      verifier,
      record.transaction,
    ),
    /finality/,
  )
  await assert.rejects(
    verifyDeployment(
      {
        ...reads,
        getTransaction: async (opts) => ({ ...(await reads.getTransaction(opts)), input: '0x00' }),
      },
      verifier,
      record.transaction,
    ),
    /deployment/,
  )
  await assert.rejects(
    verifyDeployment(reads, { ...verifier, plan: { ...first, expires: 1 } }, record.transaction),
    /expired/,
  )
  const makePin = async () => {
    const { address } = await deploy(market.bytecode.object)
    return { address, codeHash: keccak256(market.deployedBytecode.object) }
  }
  const [router, token, hook] = [await makePin(), await makePin(), await makePin()]
  const pool = {
    currency0: zeroAddress,
    currency1: token.address,
    hooks: hook.address,
    fee: 0x800000,
    tickSpacing: 60,
  }
  await mine(
    client.writeContract({
      account: operator,
      address: token.address,
      abi: market.abi,
      functionName: 'configure',
      args: [pool],
    }),
  )
  const poolId = await client.readContract({
    address: token.address,
    abi: market.abi,
    functionName: 'poolId',
  })
  const n = await client.getTransactionCount({ address: deployer })
  const collector = {
    creationHash: fee.creationHash,
    builderSettler: deployer,
    keeper: reviewer,
    residualRecipient: deployer,
    router,
    token,
    hook,
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    poolId,
    deployed: null,
  }
  const next = {
    ...first,
    nonce: n,
    stage: 'collector',
    expectedAddress: predicted(deployer, n),
    verifier: record,
    exitBps: 50,
    collector,
  }
  await assert.rejects(verify({ ...next, collector: { ...collector, poolId: hash('other') } }), /pool ID/)
  const deferred = {
    ...collector,
    builderSettler: predicted(deployer, 100),
    keeper: predicted(deployer, 101),
    residualRecipient: predicted(deployer, 102),
    router: null,
    token: null,
    hook: null,
    poolId: null,
    fee: 0,
    tickSpacing: 0,
  }
  const self = { ...next, collector: deferred, reviewHash: null, setup: 'single-machine' }
  const setupCeremony = { ...ceremony, contributions: [{ name: 'local fixture' }] }
  const { stage, expires, verifier: pin, asset, exitBps, setup } = self
  const input = { stage, expires, verifier: pin, asset, exitBps, setup, deployer, collector: { ...deferred } }
  delete input.collector.creationHash
  const unsignedSelf = draftVault({
    input,
    reviewer: deployer,
    nonce: n,
    at,
    report: null,
    ceremony: setupCeremony,
    vault,
    collector: fee,
  })
  assert.deepEqual(unsignedSelf.plan, self)
  const approved = {
    plan: self,
    signature: await operator.signMessage({ message: reviewMessage(self, deployer) }),
  }
  const launch = await verifySignedPlan(folder, approved, deployer, { at, ceremony: setupCeremony })
  await assert.rejects(
    verifySignedPlan(folder, approved, reviewer, { at, ceremony: setupCeremony }),
    /unaudited/,
  )
  await assert.rejects(verifySignedPlan(folder, approved, deployer, { at, ceremony }), /proof setup/)
  assert.throws(
    () =>
      validatePlan({ plan: { ...self, collector: { ...deferred, token } }, signature: null }, deployer, at),
    /deferred/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          plan: { ...self, collector: { ...deferred, keeper: deferred.residualRecipient } },
          signature: null,
        },
        deployer,
        at,
      ),
    /separate/,
  )
  const proposed = await checkBeforeSigning(reads, launch)
  assert.equal(proposed.nextVaultAddress, predicted(deployer, n + 1))
  const candidate = await verify(next)
  verifyDraft(next)
  await assert.rejects(
    checkBeforeSigning({ ...reads, call: async () => ({ data: '0x00' }) }, candidate),
    /simulation/,
  )
  await assert.rejects(
    checkBeforeSigning(
      {
        ...reads,
        getTransactionCount: (opts) =>
          opts.blockTag === 'pending' ? n + 1 : reads.getTransactionCount(opts),
      },
      candidate,
    ),
    /pending nonce/,
  )
  await assert.rejects(checkBeforeSigning({ ...reads, getBalance: async () => 1n }, candidate), /cost/)
  const plan = await checkBeforeSigning(reads, candidate)
  assert.equal(plan.nextVaultAddress, predicted(deployer, n + 1))
  assert.notEqual(plan.runtimeHash, fee.runtimeHash)
  const sink = await deploy(plan.unsigned.data)
  assert.equal(sink.address, plan.expectedAddress)
  assert.equal(await client.getCode({ address: sink.address }), candidate.runtime)
  await verifyDeployment(reads, candidate, sink.transaction)
  const deployed = { ...sink, codeHash: candidate.runtimeHash }
  const last = {
    ...next,
    nonce: n + 1,
    expectedAddress: plan.nextVaultAddress,
    stage: 'vault',
    collector: { ...collector, deployed },
  }
  await assert.rejects(
    verify({
      ...last,
      collector: { ...last.collector, deployed: { ...deployed, codeHash: fee.runtimeHash } },
    }),
    /deployed collector code/,
  )
  const final = await verify(last)
  assert.equal(final.runtime, vault.runtime)
  assert.equal(final.collector.creation, plan.unsigned.data)
  const mockChecks = {
    ...reads,
    call: async () => ({ data: vault.runtime }),
    estimateGas: async () => 5000000n,
  }
  const unsigned = await checkBeforeSigning(mockChecks, final)
  assert.equal(unsigned.unsigned.chainId, 56)
  assert.equal(unsigned.unsigned.nonce, n + 1)
  // The unsigned production constructor must refuse to run on this local chain.
  await assert.rejects(client.call({ account: deployer, data: unsigned.unsigned.data }))
  const noFee = { ...last, exitBps: 0, collector: null }
  verifyDraft(last)
  await assert.rejects(verify(noFee), /BNB exit fee/)
  for (const stage of [next, last]) {
    for (const exitBps of [49, 51, 100]) await assert.rejects(verify({ ...stage, exitBps }), /BNB exit fee/)
  }
  const tokenVault = await verify({ ...noFee, asset: { ...token, decimals: 6, symbol: 'FIXTURE' } })
  verifyDraft(tokenVault.plan)
  await assert.rejects(
    checkBeforeSigning({ ...mockChecks, readContract: async () => 0 }, tokenVault),
    /symbol|decimals/,
  )
  await assert.rejects(verify({ ...last, asset: tokenVault.plan.asset }), /token vault policy/)
  assert.equal(await client.getTransactionCount({ address: deployer }), n + 1)
  console.log(
    'Passed signed-plan gates, creation and finality checks, nonce and simulation gates, and local FeeBurner runtime binding.',
  )
}
try {
  await withAnvil(suite)
} finally {
  rmSync(folder, { recursive: true, force: true })
}
