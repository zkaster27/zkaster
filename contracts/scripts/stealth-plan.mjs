import { bscMainnet } from '../../src/bsc.ts'
// Pure validation and deterministic encoding. This file has no file, RPC, key or CLI access.
import {
  encodeAbiParameters,
  encodeDeployData,
  getAddress,
  getContractAddress,
  isAddress,
  keccak256,
  padHex,
  verifyMessage,
  zeroAddress,
  zeroHash,
} from 'viem'

export const BNB_EXIT_BPS = 50

export function check(ok, label) {
  if (!ok) throw Error('Vault plan rejected: ' + label + '.')
}
function fields(value, names, label) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join(' ') === names.split(' ').sort().join(' ') &&
      names.split(' ').every((key) => Object.hasOwn(value, key)),
    label,
  )
}
const address = (value, label = 'address') => {
  check(typeof value === 'string' && isAddress(value) && value !== zeroAddress, label)
  return getAddress(value)
}
const hash = (value, label = 'hash') =>
  check(typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && value !== zeroHash, label)
const integer = (n, min, max, label) => check(Number.isSafeInteger(n) && n >= min && n <= max, label)
export const predicted = (deployer, nonce) => getContractAddress({ from: deployer, nonce: BigInt(nonce) })
const pin = (item, keys) => {
  fields(item, keys, 'contract pin')
  address(item.address)
  for (const key of ['codeHash', 'transaction']) if (Object.hasOwn(item, key)) hash(item[key], key)
}

function validateCollector(c, p) {
  fields(
    c,
    'creationHash builderSettler keeper residualRecipient router token hook poolId fee tickSpacing deployed',
    'collector',
  )
  hash(c.creationHash, 'collector creation hash')
  for (const role of [c.builderSettler, c.keeper, c.residualRecipient]) address(role, 'collector role')
  if (c.router === null) {
    check(
      c.token === null && c.hook === null && c.poolId === null && c.fee === 0 && c.tickSpacing === 0,
      'deferred market',
    )
    check(
      new Set([c.keeper, c.residualRecipient, c.builderSettler, p.deployer].map((x) => getAddress(x)))
        .size === 4,
      'separate prelaunch roles',
    )
  } else {
    for (const target of [c.router, c.token, c.hook]) pin(target, 'address codeHash')
    hash(c.poolId, 'pool ID')
    integer(c.fee, 0, 0xffffff, 'pool fee')
    integer(c.tickSpacing, 1, 0x7fffff, 'tick spacing')
    const poolHash = keccak256(
      encodeAbiParameters(
        ['address', 'address', 'uint24', 'int24', 'address'].map((type) => ({ type })),
        [zeroAddress, c.token.address, c.fee, c.tickSpacing, c.hook.address],
      ),
    )
    check(c.poolId === poolHash, 'Montra pool ID')
  }
  if (p.stage === 'vault') {
    pin(c.deployed, 'address codeHash transaction')
    check(
      p.nonce > 0 && predicted(p.deployer, p.nonce - 1) === getAddress(c.deployed.address),
      'collector nonce',
    )
  } else check(c.deployed === null, 'collector already deployed')
}

export function validatePlan(config, reviewer, at) {
  fields(config, 'plan signature', 'config shape')
  const p = config.plan
  const self = p?.reviewHash === null
  fields(
    p,
    'stage chainId deployer nonce expectedAddress expires reviewHash circuitHash transcriptHash verifierHash verifierCreationHash vaultRuntimeHash vaultCreationHash verifier asset exitBps collector' +
      (self ? ' setup' : ''),
    'plan shape',
  )
  check(['verifier', 'collector', 'vault'].includes(p.stage) && p.chainId === bscMainnet.id, 'stage or chain')
  const signer = address(reviewer, 'reviewer')
  const deployer = address(p.deployer, 'deployer')
  if (self) {
    check(
      signer === deployer &&
        p.asset === null &&
        ['single-machine', 'multiple-contributions'].includes(p.setup),
      'unaudited native release',
    )
  } else check(signer !== deployer, 'reviewer must be independent of deployer')
  integer(p.nonce, 0, Number.MAX_SAFE_INTEGER - 1, 'deployer nonce')
  check(address(p.expectedAddress) === predicted(deployer, p.nonce), 'predicted deployment address')
  integer(at, 1, Number.MAX_SAFE_INTEGER, 'reference time')
  integer(p.expires, at + 1, Number.MAX_SAFE_INTEGER, 'review expiry')
  for (const k of [
    ...(self ? [] : ['reviewHash']),
    'circuitHash',
    'transcriptHash',
    'verifierHash',
    'verifierCreationHash',
    'vaultRuntimeHash',
    'vaultCreationHash',
  ])
    hash(p[k], k)
  integer(p.exitBps, 0, 9999, 'exit basis points')
  if (p.stage === 'verifier') check(p.verifier === null && p.exitBps === 0, 'verifier stage')
  else pin(p.verifier, 'address transaction')
  if (p.asset !== null) {
    check(p.stage === 'vault' && p.exitBps === 0, 'token vault policy')
    pin(p.asset, 'address codeHash symbol decimals')
    integer(p.asset.decimals, 0, 18, 'token decimals')
    check(
      typeof p.asset.symbol === 'string' &&
        /^[A-Za-z0-9_.-]{1,16}$/.test(p.asset.symbol) &&
        p.asset.symbol.toUpperCase() !== 'BNB',
      'token symbol',
    )
  }
  if (p.asset === null && p.stage !== 'verifier')
    check(p.exitBps === BNB_EXIT_BPS, 'BNB exit fee must be 50 basis points')
  if (p.exitBps) validateCollector(p.collector, p)
  else check(p.stage !== 'collector' && p.collector === null, 'collector or exit fee')
  const distinct = [
    ...(self ? [] : [signer]),
    deployer,
    p.expectedAddress,
    p.verifier?.address,
    p.asset?.address,
    p.collector?.deployed?.address,
    p.collector?.hook?.address,
    p.collector?.router?.address,
    p.collector?.token?.address,
  ]
    .filter(Boolean)
    .map((value) => address(value))
  check(new Set(distinct).size === distinct.length, 'duplicate addresses')
  return p
}

const sorted = (obj) =>
  obj && typeof obj === 'object'
    ? Object.fromEntries(
        Object.keys(obj)
          .sort()
          .map((key) => [key, sorted(obj[key])]),
      )
    : obj

// The reviewer signs the complete plan rather than an opaque hash. Only strictly
// typed addresses, hashes, strings and integers reach the representation below.
export function reviewMessage(plan, reviewer) {
  if (plan.reviewHash === null)
    return [
      'Stealth BNB Smart Chain unaudited release v1',
      'Deployer ' + getAddress(reviewer),
      'I authorize this BNB deployment without an independent audit.',
      JSON.stringify(sorted(plan)),
    ].join('\n')
  return [
    'Stealth BNB Smart Chain deployment review v1',
    'Reviewer ' + getAddress(reviewer),
    'I reviewed the referenced report and approve this exact deployment plan.',
    JSON.stringify(sorted(plan)),
  ].join('\n')
}
export async function verifyApproval(config, reviewer) {
  const signature = config.signature
  check(typeof signature === 'string' && /^0x[0-9a-fA-F]{130}$/.test(signature), 'missing review signature')
  check(
    await verifyMessage({
      address: getAddress(reviewer),
      message: reviewMessage(config.plan, reviewer),
      signature,
    }).catch(() => false),
    'review signature',
  )
}

function noDevelopmentMaterial(c) {
  const devHashes = [
    '0xe521f8370a2dbeccd235f83da7500f69c89bc1d2329edce3c62741e3b590be47',
    '0xe8a738d3aa7881a1a1a6a52b757d3c1c2539aecb8c9d862005b5b71c8617ce6d',
    '0x6c78659083534f090b0663ed34ed5bcff9d7aa8510c5519d621ef9dfdda47b84',
  ]
  const devCoordinates = [
    '08dd4b70a880dbbaf673d7a21c4cf3ea9f2ded7480d868c65f0dee4075abf43a',
    '01bc6aeb02c96c79da7c1357250d71c8643f72d9733a1083450a5fd0dcbc711b',
  ]
  check(
    !devHashes.includes(c.verifierHash) &&
      !devCoordinates.some((x) => c.verifierRuntime.toLowerCase().includes(x)),
    'development verifier',
  )
}

function collectorCode(p, artifact) {
  const c = p.collector
  check(c.creationHash === keccak256(artifact.bytecode), 'collector creation code')
  const vault = p.stage === 'vault' ? p.expectedAddress : predicted(p.deployer, p.nonce + 1)
  const pool = {
    currency0: zeroAddress,
    currency1: c.token?.address ?? zeroAddress,
    fee: c.fee,
    tickSpacing: c.tickSpacing,
    hooks: c.hook?.address ?? zeroAddress,
  }
  const args = [
    vault,
    c.builderSettler,
    c.keeper,
    c.residualRecipient,
    c.router?.address ?? zeroAddress,
    pool,
  ]
  const creation = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args })
  // solc 0.8.28 orders the immutable IDs by source declaration. Check each
  // patch site, and later compare every byte against eth_call and deployed code.
  const slots = Object.keys(artifact.immutableReferences).sort((a, b) => Number(a) - Number(b))
  const addresses = [vault]
  check(slots.length === addresses.length, 'collector immutable count')
  let runtime = artifact.runtime
  for (const [i, id] of slots.entries()) {
    const sites = artifact.immutableReferences[id]
    check(sites.length > 0, 'collector immutable sites')
    for (const { start, length } of sites) {
      const pos = 2 + 2 * start
      check(length === 32 && runtime.slice(pos, pos + 64) === '0'.repeat(64), 'collector immutable position')
      runtime =
        runtime.slice(0, pos) +
        padHex(addresses[i], { size: 32 }).slice(2).toLowerCase() +
        runtime.slice(pos + 64)
    }
  }
  if (c.deployed) check(c.deployed.codeHash === keccak256(runtime), 'deployed collector code pin')
  return { creation, runtime, vault }
}

export function encodeCandidate(plan, ceremony, vault, collectorArtifact) {
  const p = plan
  for (const key of ['circuitHash', 'transcriptHash', 'verifierHash']) check(p[key] === ceremony[key], key)
  check(
    keccak256(ceremony.verifierRuntime) === p.verifierHash &&
      keccak256(ceremony.verifierCreation) === p.verifierCreationHash,
    'verifier bytecode',
  )
  if (p.reviewHash === null) {
    const count = ceremony.contributions?.length
    check(p.setup === 'single-machine' ? count === 1 : count >= 2, 'proof setup disclosure')
  }
  noDevelopmentMaterial(ceremony)
  check(
    keccak256(vault.bytecode) === p.vaultCreationHash && keccak256(vault.runtime) === p.vaultRuntimeHash,
    'vault bytecode',
  )
  const collector = p.collector ? collectorCode(p, collectorArtifact) : undefined
  let creation, runtime
  if (p.stage === 'verifier') {
    creation = ceremony.verifierCreation
    runtime = ceremony.verifierRuntime
  } else if (p.stage === 'collector') {
    creation = collector.creation
    runtime = collector.runtime
  } else {
    const fee = p.collector?.deployed
    creation = encodeDeployData({
      abi: vault.abi,
      bytecode: vault.bytecode,
      args: [
        p.verifier.address,
        p.verifierHash,
        p.asset?.address ?? zeroAddress,
        p.asset?.codeHash ?? zeroHash,
        fee?.address ?? zeroAddress,
        fee?.codeHash ?? zeroHash,
        p.exitBps,
        BigInt(p.chainId),
      ],
    })
    runtime = vault.runtime
  }
  for (const [code, max] of [
    [creation, 49152],
    [runtime, 24576],
  ]) {
    check(
      typeof code === 'string' && /^0x(?:[0-9a-f]{2})+$/.test(code) && code.length <= max * 2 + 2,
      'bytecode size or format',
    )
  }
  return {
    plan,
    ceremony,
    collector,
    creation,
    runtime,
    creationInputHash: keccak256(creation),
    runtimeHash: keccak256(runtime),
  }
}
