import { bscMainnet } from '../bsc.ts'
// Platform-neutral validation, shared by browser, worker, service and operator tooling.
import { getAddress, isAddress, keccak256, zeroAddress, zeroHash, type Address, type Hash } from 'viem'
export type AssetInfo = { symbol: string; decimals: number; address?: Address; codeHash?: Hash }
export type VaultInfo = {
  address: Address
  deploy: Hash
  chainId: number
  asset: AssetInfo
  feeCollector?: Address
  exitBps: number
  deployedBlock: bigint
  verifier: Address
}
export type Pin = { sha256: string; bytes: number }
export type ArtifactPins = { wasm: Pin; zkey: Pin; vkey: Pin }
export type Deployment = VaultInfo & {
  blockHash: Hash
  creationInputHash: Hash
  runtimeHash: Hash
  verifierHash: Hash
  collectorHash?: Hash
}
export type Manifest = {
  chainId: number
  vaults: Deployment[]
  relayAddress?: Address
  artifacts?: ArtifactPins
  setup?: 'single-machine' | 'multiple-contributions'
  reviewHash?: Hash
  transcriptHash?: Hash
  circuitHash?: Hash
}
function valid(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid private wallet release.')
}
function object(value: unknown): Record<string, unknown> {
  valid(value && typeof value === 'object' && !Array.isArray(value))
  return value as Record<string, unknown>
}
function hash(value: unknown): Hash {
  valid(typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && value !== zeroHash)
  return value as Hash
}
function address(value: unknown): Address {
  valid(typeof value === 'string' && isAddress(value) && value.toLowerCase() !== zeroAddress)
  return getAddress(value)
}
function file(value: unknown, max: number): Pin {
  const r = object(value)
  valid(
    typeof r.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(r.sha256) &&
      typeof r.bytes === 'number' &&
      Number.isSafeInteger(r.bytes) &&
      r.bytes > 0 &&
      r.bytes <= max,
  )
  return { sha256: r.sha256, bytes: r.bytes }
}
function asset(value: unknown): AssetInfo {
  const a = object(value)
  valid(
    typeof a.symbol === 'string' &&
      /^[A-Za-z0-9_.-]{1,16}$/.test(a.symbol) &&
      typeof a.decimals === 'number' &&
      Number.isSafeInteger(a.decimals) &&
      a.decimals >= 0 &&
      a.decimals <= 18,
  )
  if (a.address === undefined) {
    valid(a.symbol === 'BNB' && a.decimals === 18 && a.codeHash === undefined)
    return { symbol: 'BNB', decimals: 18 }
  }
  valid(a.symbol.toUpperCase() !== 'BNB')
  return { symbol: a.symbol, decimals: a.decimals, address: address(a.address), codeHash: hash(a.codeHash) }
}
export function parseManifest(raw: unknown, local = false): Manifest {
  const input = object(raw)
  const chainId = local ? 31337 : bscMainnet.id
  valid(
    input.version === 1 &&
      input.chainId === chainId &&
      Array.isArray(input.vaults) &&
      input.vaults.length <= 32,
  )
  if (!input.vaults.length) return { chainId, vaults: [] }
  const p = object(input.artifacts)
  const artifacts = {
    wasm: file(p.wasm, 12 * 1024 * 1024),
    zkey: file(p.zkey, 64 * 1024 * 1024),
    vkey: file(p.vkey, 65536),
  }
  const setup = input.setup
  if (input.audit !== undefined || setup !== undefined)
    valid(
      input.audit === 'unaudited' &&
        input.reviewHash === undefined &&
        (setup === 'single-machine' || setup === 'multiple-contributions'),
    )
  const reviewHash = setup ? undefined : hash(input.reviewHash),
    transcriptHash = hash(input.transcriptHash),
    circuitHash = hash(input.circuitHash)
  const relayAddress = input.relayAddress === undefined ? undefined : address(input.relayAddress)
  const vaults = input.vaults.map((item): Deployment => {
    const v = object(item)
    valid(typeof v.deployedBlock === 'string' && /^[1-9]\d{0,18}$/.test(v.deployedBlock))
    const token = asset(v.asset)
    valid(typeof v.exitBps === 'number' && Number.isInteger(v.exitBps) && v.exitBps >= 0 && v.exitBps < 10000)
    valid(v.exitBps === 0 ? v.feeCollector === undefined && v.collectorHash === undefined : !token.address)
    const feeCollector = v.exitBps ? address(v.feeCollector) : undefined
    const collectorHash = v.exitBps ? hash(v.collectorHash) : undefined
    const vault = address(v.address),
      verifier = address(v.verifier)
    const all = [vault, verifier, token.address, feeCollector, relayAddress].filter(Boolean)
    valid(new Set(all).size === all.length)
    return {
      address: vault,
      verifier,
      asset: token,
      chainId,
      deploy: hash(v.deploy),
      deployedBlock: BigInt(v.deployedBlock),
      blockHash: hash(v.blockHash),
      creationInputHash: hash(v.creationInputHash),
      runtimeHash: hash(v.runtimeHash),
      verifierHash: hash(v.verifierHash),
      feeCollector,
      collectorHash,
      exitBps: v.exitBps,
    }
  })
  for (const items of [
    vaults.map((v) => v.address),
    vaults.map((v) => v.deploy),
    vaults.map((v) => v.asset.address),
    vaults.map((v) => v.asset.symbol.toUpperCase()),
  ])
    valid(new Set(items).size === vaults.length)
  valid(
    vaults.every((v) => v.verifierHash === vaults[0].verifierHash && v.runtimeHash === vaults[0].runtimeHash),
  )
  return { chainId, vaults, relayAddress, artifacts, setup, reviewHash, transcriptHash, circuitHash }
}
export function codeMatches(code: Hash | undefined, expected: Hash) {
  return !!code && code !== '0x' && keccak256(code) === expected
}
