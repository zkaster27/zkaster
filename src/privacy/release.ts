import { bscMainnet } from '../bsc.ts'
import { bscTransport, pacedRpc } from './rpc.ts'
import { createPublicClient, defineChain, http, type Address } from 'viem'
import { vaultAbi } from './abi'
import { manifest, rehearsal } from './bundle'
import { attest } from './attestation'
import type { VaultInfo } from './manifest'
export type { VaultInfo } from './manifest'
export type Release = {
  vaults: VaultInfo[]
  relay: boolean
  relayBusy: boolean
  relayAddress?: Address
  directory: boolean
}

const endpoint = rehearsal ? 'http://127.0.0.1:8545' : bscMainnet.rpc
export const network = defineChain({
  id: manifest.chainId,
  name: bscMainnet.name,
  nativeCurrency: bscMainnet.nativeCurrency,
  rpcUrls: { default: { http: [endpoint] } },
})
export const reader = createPublicClient({
  chain: network,
  cacheTime: 0,
  ccipRead: false,
  transport: rehearsal
    ? http(endpoint, { retryCount: 0 })
    : bscTransport({
        fetchFn: pacedRpc(),
        retryCount: 0,
        timeout: 16000,
        batch: { batchSize: 4, wait: 8 },
        fetchOptions: {
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        },
      }),
})
export async function verifyVault(v: VaultInfo): Promise<void> {
  const pin = manifest.vaults.find((p) => p.deploy === v.deploy)
  if (
    !pin ||
    v.chainId !== pin.chainId ||
    v.address !== pin.address ||
    v.verifier !== pin.verifier ||
    v.feeCollector !== pin.feeCollector ||
    (!pin.feeCollector && v.exitBps !== pin.exitBps) ||
    v.deployedBlock !== pin.deployedBlock ||
    v.asset.address !== pin.asset.address ||
    v.asset.symbol !== pin.asset.symbol ||
    v.asset.decimals !== pin.asset.decimals
  )
    throw Error('Unrecognized vault. Check the app and wallet network.')
  await attest(reader, pin)
}
export async function currentRate(v: VaultInfo) {
  if (!v.feeCollector) return v.exitBps
  const bps = await reader.readContract({ address: v.address, abi: vaultAbi, functionName: 'exitBps' })
  if (!Number.isInteger(bps) || bps < 0 || bps >= 10000) throw Error('Cannot verify the withdrawal fee.')
  return bps
}
export async function checkRate(v: VaultInfo) {
  if ((await currentRate(v)) !== v.exitBps)
    throw Error('The withdrawal fee changed. Reopen the wallet and review the new payout.')
}
export async function getRelease(): Promise<Release> {
  if (!manifest.vaults.length) throw Error('No verified vault is connected.')
  // A directory or relay outage must not prevent a holder from recovering their own notes.
  const [vaults, status] = await Promise.all([
    Promise.all(manifest.vaults.map(async (v) => ({ ...v, exitBps: await currentRate(v) }))),
    fetch('/api/stealth/privacy/status', {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
      .then(async (r) =>
        r.ok && r.headers.get('content-type')?.includes('application/json') ? await r.json() : null,
      )
      .catch(() => null),
  ])
  const available =
    status?.chainId === manifest.chainId &&
    status?.transcript === manifest.transcriptHash &&
    Array.isArray(status?.deployments) &&
    vaults.every((v) => status.deployments.includes(v.deploy))
  const relayAddress =
    available &&
    (status.relay === true || status.relayBusy === true) &&
    status.address === manifest.relayAddress
      ? manifest.relayAddress
      : undefined
  return {
    vaults,
    relay: !!relayAddress && status.relay === true,
    relayBusy: !!relayAddress && status.relayBusy === true,
    relayAddress,
    directory: available && status.directory === true,
  }
}
