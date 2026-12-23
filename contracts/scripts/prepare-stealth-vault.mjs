import { bscMainnet } from '../../src/bsc.ts'
// Read-only release checks for a single direct CREATE on BNB Smart Chain. This script
// cannot sign, send transactions, select a wallet or override the RPC endpoint.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPublicClient, getAddress, http, keccak256, parseAbi } from 'viem'
import { buildStealthVault, readArtifact } from './build-stealth-vault.mjs'
import {
  check,
  encodeCandidate,
  predicted,
  reviewMessage,
  validatePlan,
  verifyApproval,
} from './stealth-plan.mjs'

const identity = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function poolId() view returns (bytes32)',
  'function hook() view returns (address)',
  'function exitCollector() view returns (address)',
])
const now = () => Math.floor(Date.now() / 1000)

function readLimited(path, max) {
  const stat = statSync(path)
  check(stat.isFile() && stat.size > 0 && stat.size <= max, 'file size')
  return readFileSync(path)
}
async function prepare(folder, plan, preverified) {
  if (plan.reviewHash !== null) {
    const report = readLimited(join(folder, 'vault-review.pdf'), 64 * 1024 * 1024)
    check(
      report.subarray(0, 5).toString() === '%PDF-' && keccak256(report) === plan.reviewHash,
      'review report',
    )
  }
  const ceremony =
    preverified ??
    (await (
      await import('../../scripts/ceremony.mjs')
    ).verifyCeremony(folder, { reviewed: plan.setup !== 'single-machine' }))
  const vault = buildStealthVault()
  return encodeCandidate(plan, ceremony, vault, plan.collector ? readArtifact('FeeBurner') : undefined)
}

// Trusted callers binding several deployments may pass the result of one
// verifyCeremony(folder, {reviewed:true}) and the deployment's canonical timestamp.
// Neither override is accepted from JSON or from the command line.
export async function verifySignedPlan(folder, config, reviewer, { at = now(), ceremony } = {}) {
  const data = structuredClone(config)
  const plan = validatePlan(data, reviewer, at)
  await verifyApproval(data, reviewer)
  return prepare(folder, plan, ceremony)
}

const same = (a, b) => !!a && !!b && getAddress(a) === getAddress(b)
const empty = (code) => code === undefined || code === '0x'
const read = (client, blockNumber, address, functionName) =>
  client.readContract({ address, abi: identity, functionName, blockNumber })

async function heads(client) {
  const [chain, latest, finalized] = await Promise.all([
    client.getChainId(),
    client.getBlock({ blockTag: 'latest' }),
    client.getBlock({ blockTag: 'finalized' }),
  ])
  check(
    chain === bscMainnet.id &&
      latest.hash &&
      finalized.hash &&
      latest.number >= finalized.number &&
      finalized.number > 0n,
    'chain or finality',
  )
  return { latest, finalized }
}
async function stable(client, { latest, finalized }) {
  const [a, b, chain] = await Promise.all([
    client.getBlock({ blockNumber: latest.number }),
    client.getBlock({ blockNumber: finalized.number }),
    client.getChainId(),
  ])
  check(
    a.hash === latest.hash && b.hash === finalized.hash && chain === bscMainnet.id,
    'chain changed during verification',
  )
}
async function pinCode(client, blockNumber, { address, codeHash }) {
  const actual = await client.getCode({ address, blockNumber })
  check(!empty(actual) && keccak256(actual) === codeHash, 'contract code pin')
}
async function deployed(client, state, address, hash, creation, runtime, provenance) {
  const [transaction, receipt, code] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
    client.getCode({ address, blockNumber: state.latest.number }),
  ])
  check(
    receipt.status === 'success' &&
      same(receipt.contractAddress, address) &&
      receipt.transactionHash === hash &&
      transaction.hash === hash &&
      transaction.chainId === bscMainnet.id &&
      transaction.to === null &&
      transaction.value === 0n &&
      transaction.input === creation &&
      same(receipt.from, transaction.from) &&
      same(predicted(transaction.from, transaction.nonce), address) &&
      transaction.blockNumber === receipt.blockNumber &&
      transaction.blockHash === receipt.blockHash &&
      receipt.blockNumber > 0n &&
      receipt.blockNumber <= state.finalized.number &&
      code === runtime,
    'deployment, finality or bytecode',
  )
  if (provenance)
    check(
      same(transaction.from, provenance.deployer) && transaction.nonce === provenance.nonce,
      'deployer or nonce',
    )
  const block = await client.getBlock({ blockNumber: receipt.blockNumber })
  check(
    block.number === receipt.blockNumber && block.hash === receipt.blockHash && block.timestamp > 0n,
    'canonical creation block',
  )
  return { transaction, receipt, block }
}

async function dependencies(client, candidate, state) {
  const { plan: p, ceremony, collector } = candidate
  const at = state.latest.number
  const checks = []
  if (p.verifier)
    checks.push(
      deployed(
        client,
        state,
        p.verifier.address,
        p.verifier.transaction,
        ceremony.verifierCreation,
        ceremony.verifierRuntime,
      ),
    )
  if (p.asset) {
    checks.push(pinCode(client, at, p.asset))
    checks.push(
      read(client, at, p.asset.address, 'symbol').then((value) =>
        check(value === p.asset.symbol, 'asset symbol'),
      ),
    )
    checks.push(
      read(client, at, p.asset.address, 'decimals').then((value) =>
        check(value === p.asset.decimals, 'asset decimals'),
      ),
    )
  }
  if (p.collector) {
    const c = p.collector
    if (c.router) {
      for (const target of [c.router, c.token, c.hook]) checks.push(pinCode(client, at, target))
      checks.push(
        read(client, at, c.token.address, 'hook').then((value) =>
          check(same(value, c.hook.address), 'Montra hook'),
        ),
      )
      checks.push(
        read(client, at, c.token.address, 'poolId').then((value) => check(value === c.poolId, 'Montra pool')),
      )
    }
    if (c.deployed) {
      checks.push(
        deployed(
          client,
          state,
          c.deployed.address,
          c.deployed.transaction,
          collector.creation,
          collector.runtime,
          { deployer: p.deployer, nonce: p.nonce - 1 },
        ),
      )
      checks.push(
        read(client, at, c.deployed.address, 'exitCollector').then((value) =>
          check(same(value, p.expectedAddress), 'collector source'),
        ),
      )
    }
  }
  await Promise.all(checks)
}

// Verify a signed plan against the exact creation transaction before binding a
// release. Uses live runtime and a canonical finalized deployment receipt.
export async function verifyDeployment(client, candidate, transactionHash) {
  const p = candidate.plan
  const state = await heads(client)
  const [result] = await Promise.all([
    deployed(client, state, p.expectedAddress, transactionHash, candidate.creation, candidate.runtime, p),
    dependencies(client, candidate, state),
  ])
  check(result.block.timestamp < BigInt(p.expires), 'review expired before deployment')
  await stable(client, state)
  return result
}

async function unoccupied(client, address, blockNumber) {
  const [code, nonce] = await Promise.all([
    client.getCode({ address, blockNumber }),
    client.getTransactionCount({ address, blockNumber }),
  ])
  check(empty(code) && nonce === 0, 'occupied CREATE address')
}
export async function checkBeforeSigning(client, candidate) {
  const p = candidate.plan
  const state = await heads(client)
  const blockNumber = state.latest.number
  const account = p.deployer
  const [code, balance, nonce, pending] = await Promise.all([
    client.getCode({ address: account, blockNumber }),
    client.getBalance({ address: account, blockNumber }),
    client.getTransactionCount({ address: account, blockNumber }),
    client.getTransactionCount({ address: account, blockTag: 'pending' }),
    unoccupied(client, p.expectedAddress, blockNumber),
    p.stage === 'collector' && unoccupied(client, candidate.collector.vault, blockNumber),
    dependencies(client, candidate, state),
  ])
  check(
    empty(code) && balance > 0n && nonce === pending && nonce === p.nonce,
    'deployer, balance or pending nonce',
  )
  const request = { account, data: candidate.creation, value: 0n, blockNumber }
  const [result, gas, price] = await Promise.all([
    client.call(request),
    client.estimateGas(request),
    client.getGasPrice(),
  ])
  check(result.data === candidate.runtime, 'constructor simulation')
  check(gas > 0n && price > 0n && balance >= gas * price, 'estimated deployment cost')
  await stable(client, state)
  check(
    (await client.getTransactionCount({ address: account, blockTag: 'pending' })) === nonce,
    'pending nonce changed',
  )
  check(state.latest.timestamp < BigInt(p.expires) && now() < p.expires, 'review expired')
  return {
    stage: p.stage,
    expectedAddress: p.expectedAddress,
    creationInputHash: candidate.creationInputHash,
    runtimeHash: candidate.runtimeHash,
    estimatedGas: gas.toString(),
    estimatedGasPriceWei: price.toString(),
    ...(p.stage === 'collector' ? { nextVaultAddress: candidate.collector.vault } : {}),
    unsigned: { chainId: p.chainId, from: account, nonce, value: '0x0', data: candidate.creation },
  }
}

async function main(args) {
  const review = args[0] === 'review'
  if (review) args.shift()
  check(
    args.length === 3,
    'usage: prepare-stealth-vault.mjs [review] <ceremony folder> <config.json> <trusted reviewer address>',
  )
  const [folder, path, reviewer] = args
  const config = JSON.parse(readLimited(path, 64 * 1024).toString('utf8'))
  if (review) {
    check(config.signature === null, 'use signature=null to review')
    const plan = validatePlan(config, reviewer, now())
    await prepare(folder, plan)
    check(now() < plan.expires, 'review expiry')
    console.log(reviewMessage(plan, reviewer))
    return
  }
  const candidate = await verifySignedPlan(folder, config, reviewer)
  const client = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(bscMainnet.rpc, {
      retryCount: 0,
      timeout: 30000,
      fetchOptions: { redirect: 'error', credentials: 'omit', cache: 'no-store' },
    }),
  })
  console.log(JSON.stringify(await checkBeforeSigning(client, candidate), null, 2))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => {
    const reason = error.message?.startsWith('Vault plan rejected:')
      ? error.message
      : error.code === 'ENOENT'
        ? 'Missing configuration, review or ceremony file.'
        : 'Could not verify all release evidence and chain state.'
    console.error(reason, 'No transaction was submitted.')
    process.exitCode = 1
  })
}
