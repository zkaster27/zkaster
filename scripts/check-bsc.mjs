import { bscMainnet } from '../src/bsc.ts'
// BNB Smart Chain compatibility smoke test. No sender, wallet, keys, signing, RPC
// overrides, state overrides, real proofs or application bytecode leave this process.
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { concatHex, keccak256, size, toHex } from 'viem'
import { readArtifact } from '../contracts/scripts/build-stealth-vault.mjs'

const endpoint = bscMainnet.rpc
const expectedId = BigInt(bscMainnet.id)
const allowed = new Set([
  'eth_chainId',
  'eth_gasPrice',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getTransactionReceipt',
  'eth_getLogs',
  'eth_call',
  'eth_estimateGas',
])
const word = (n) => toHex(n, { size: 32 })
const address = (n) => toHex(n, { size: 20 })
const requireValue = (ok, msg) => {
  if (!ok) throw Error(msg)
}
let nextId = 0
// The public endpoint limits bursts, especially when estimating deployment gas.
// Pace read-only checks together and honour Retry-After before another request.
let queue = Promise.resolve()
function rpc(method, ...params) {
  requireValue(allowed.has(method), 'Unexpected RPC method.')
  const result = queue.then(() => request(method, params))
  const pace = () => wait(350)
  queue = result.then(pace, pace)
  return result
}
async function request(method, params, attempt = 0) {
  const id = ++nextId
  const response = await fetch(method === 'eth_getLogs' ? bscMainnet.logsRpc : endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id }),
    signal: AbortSignal.timeout(20000),
  })
  if (response.status === 429 && attempt < 3) {
    const retry = response.headers.get('retry-after')
    const cooldown =
      retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : (Date.parse(retry ?? '') || 0) - Date.now()
    await response.body?.cancel()
    requireValue(cooldown <= 120000, 'RPC rate limit. Retry the compatibility check later.')
    await wait(Math.max(cooldown, 3000 * 2 ** attempt))
    return request(method, params, attempt + 1)
  }
  requireValue(response.ok, method + ' HTTP ' + response.status + '.')
  const body = await response.json()
  requireValue(
    body.id === id && body.jsonrpc === '2.0' && !body.error && body.result != null,
    method + ' failed (RPC ' + (body.error?.code ?? 'invalid response') + ').',
  )
  return body.result
}
function qty(hex) {
  requireValue(typeof hex === 'string' && /^0x(0|[1-9a-f][a-f0-9]*)$/i.test(hex), 'Invalid RPC quantity.')
  return BigInt(hex)
}
async function block(tag) {
  const b = await rpc('eth_getBlockByNumber', tag, false)
  requireValue(
    /^0x[0-9a-f]{64}$/i.test(b.hash) && qty(b.number) > 0n && qty(b.timestamp) > 0n,
    'Invalid block ' + tag + '.',
  )
  return {
    number: qty(b.number),
    hash: b.hash,
    timestamp: qty(b.timestamp),
    gasLimit: qty(b.gasLimit),
    baseFeePerGas: qty(b.baseFeePerGas),
  }
}

async function checkNetwork() {
  requireValue(qty(await rpc('eth_chainId')) === expectedId, 'Unexpected network.')
  // Secondary heads can advance while these calls are in flight. Fetch
  // latest after the lower tags, then recheck all sampled hashes by number.
  const [finalized, safe, gasPrice] = await Promise.all([
    block('finalized'),
    block('safe'),
    rpc('eth_gasPrice'),
  ])
  const latest = await block('latest')
  requireValue(
    latest.number >= safe.number &&
      safe.number >= finalized.number &&
      latest.timestamp >= safe.timestamp &&
      safe.timestamp >= finalized.timestamp,
    'Block tags moved unexpectedly. Retry with a new snapshot.',
  )
  requireValue(qty(gasPrice) > 0n && latest.gasLimit > 0n, 'Missing gas price.')
  return {
    latest,
    safe,
    finalized,
    gasPriceWei: qty(gasPrice),
    finalityLagSeconds: latest.timestamp - finalized.timestamp,
  }
}
async function checkCanonicality(network) {
  const unique = new Map([network.latest, network.safe, network.finalized].map((b) => [b.hash, b.number]))
  await Promise.all(
    [...unique].map(async ([hash, n]) => {
      const b = await block(toHex(n))
      requireValue(b.number === n && b.hash === hash, 'Block changed during the check.')
    }),
  )
  requireValue(qty(await rpc('eth_chainId')) === expectedId, 'Unexpected network after probes.')
}
async function checkEvm(network) {
  const at = toHex(network.finalized.number)
  // CHAINID and NUMBER must reflect the BSC block used by the vault constructor.
  // Copy both words with Cancun MCOPY and return them without deploying any code.
  const data = '0x465f524360205260405f60405e60406040f3'
  const [result, logs] = await Promise.all([
    rpc('eth_call', { data }, at),
    rpc('eth_getLogs', {
      address: address(0),
      fromBlock: toHex(network.finalized.number - 999n),
      toBlock: at,
    }),
  ])
  requireValue(
    result === concatHex([word(expectedId), word(network.finalized.number)]),
    'Unexpected EVM chain or block number.',
  )
  requireValue(Array.isArray(logs), 'Vault event queries unavailable.')
  return {
    evmNumber: network.finalized.number,
    push0: true,
    mcopy: true,
    getLogs: true,
    planningGasCeiling: network.latest.gasLimit,
  }
}

// EIP-196/EIP-197 generator vectors. The base field p differs from the BN254
// scalar field. Compute 2P independently using the tangent at P=(1,2).
async function checkBn254(tag) {
  const p = 21888242871839275222246405745257275088696311157297823662689037894645226208583n
  const mod = (n) => ((n % p) + p) % p
  const slope = mod(3n * ((p + 1n) / 4n))
  const x = mod(slope * slope - 2n),
    y = mod(slope * (1n - x) - 2n)
  const bytes = (...values) => concatHex(values.map(word))
  const g2 = [
    11559732032986387107991004021392285783925812861821192530917403151452391805634n,
    10857046999023057135944570762232829481370756359578518086990519993285655852781n,
    4082367875863433681332203403145435568316851327593401208105741076214120093531n,
    8495653923123431417604973247489272438418190587263600148770280649306958101930n,
  ]
  const pair = bytes(1n, 2n, ...g2)
  const inverse = bytes(1n, p - 2n, ...g2)
  const vectors = [
    ['ecAdd', 6, bytes(1n, 2n, 1n, 2n), bytes(x, y)],
    ['ecMul', 7, bytes(1n, 2n, 2n), bytes(x, y)],
    ['pairingFalse', 8, pair, word(0n)],
    ['pairingTrue', 8, concatHex([pair, inverse]), word(1n)],
    ['pairingFour', 8, concatHex([pair, inverse, pair, inverse]), word(1n)],
  ]
  const results = {}
  for (const [name, id, data, expected] of vectors) {
    const request = { to: address(id), data }
    const [actual, estimate] = await Promise.all([
      rpc('eth_call', request, tag),
      rpc('eth_estimateGas', request, tag),
    ])
    requireValue(actual === expected && qty(estimate) > 0n, name + ' failed its public test vector.')
    results[name] = { matched: true, standaloneGas: qty(estimate) }
  }
  return results
}

async function checkSize(vault, network, ceiling) {
  const runtimeBytes = size(vault.runtime)
  const initBytes = size(vault.bytecode) + 8 * 32
  requireValue(runtimeBytes <= 24576 && initBytes <= 49152, 'Vault exceeds the standard EVM bytecode limits.')
  // Synthetic STOP-only runtime, nonzero padding. Match the compiled sizes
  // exactly, without publishing the release, configuration, or signed calldata.
  const header = '61' + runtimeBytes.toString(16).padStart(4, '0') + '8061000b5f395ff3'
  const placeholder = '0x00' + '5b'.repeat(runtimeBytes - 1)
  const data =
    '0x' + header + placeholder.slice(2) + '01'.repeat(initBytes - runtimeBytes - header.length / 2)
  requireValue(size(data) === initBytes && header.length === 22, 'Incorrect synthetic initcode size.')
  const at = toHex(network.latest.number)
  const [runtime, estimate] = await Promise.all([
    rpc('eth_call', { data }, at),
    rpc('eth_estimateGas', { data }, at),
  ])
  const simulatedGas = qty(estimate)
  requireValue(
    runtime === placeholder && simulatedGas > 0n && simulatedGas < ceiling,
    'Vault-sized synthetic creation simulation failed.',
  )
  return {
    runtimeBytes,
    initBytes,
    runtimeHash: keccak256(vault.runtime),
    syntheticCreationGas: simulatedGas,
    syntheticCostWei: simulatedGas * network.gasPriceWei,
    includesVaultConstructor: false,
  }
}

async function historicalSample(network) {
  // Recovery needs historical receipts and event ranges. The optional historical
  // code probe reports archive support separately for operator accounting.
  const n = network.finalized.number > 1000000n ? network.finalized.number - 1000000n : 1n
  const old = await rpc('eth_getBlockByNumber', toHex(n), false)
  const tx = old.transactions[0]
  requireValue(!!tx && qty(old.number) === n, 'No historical sample transaction.')
  const [receipt, logs] = await Promise.all([
    rpc('eth_getTransactionReceipt', tx),
    rpc('eth_getLogs', { address: address(0), fromBlock: toHex(n), toBlock: toHex(n + 999n) }),
  ])
  requireValue(
    receipt.blockHash === old.hash && receipt.transactionHash === tx && Array.isArray(logs),
    'Historical receipt or logs unavailable.',
  )
  const sample = { block: n, receipt: true, logs: true }
  try {
    const code = await rpc('eth_getCode', address(0x1000), toHex(n))
    return { ...sample, archiveCode: typeof code === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(code) }
  } catch (error) {
    return { ...sample, archiveCode: false, reason: error.message }
  }
}

export async function checkBsc() {
  const vault = readArtifact('StealthVault')
  const network = await checkNetwork()
  const [evm, historical] = await Promise.all([checkEvm(network), historicalSample(network)])
  const [bn254, bytecode] = await Promise.all([
    checkBn254(toHex(network.latest.number)),
    checkSize(vault, network, evm.planningGasCeiling),
  ])
  await checkCanonicality(network)
  return {
    endpoint,
    logsEndpoint: bscMainnet.logsRpc,
    chainId: bscMainnet.id,
    observedAt: new Date().toISOString(),
    network,
    evm,
    bn254,
    bytecode,
    historical,
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) {
    console.error('Run node scripts/check-bsc.mjs without arguments.')
    process.exitCode = 1
  } else
    checkBsc()
      .then((result) => {
        console.log(JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
      })
      .catch((error) => {
        console.error(
          error.code === 'ENOENT' ? 'Build the local StealthVault artifact first.' : error.message,
        )
        process.exitCode = 1
      })
}
