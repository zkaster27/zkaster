import { bscMainnet } from '../src/bsc.ts'
import { pacedRpc } from '../src/privacy/rpc.ts'
// Read the live configuration or simulate a change. The current admin signs in their own wallet.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createPublicClient, encodeFunctionData, getAddress, http, parseAbi, zeroAddress } from 'viem'
import { parseManifest } from '../src/privacy/manifest.ts'
import { attest } from '../src/privacy/attestation.ts'

const abi = parseAbi([
  'function configure(uint256 expectedRevision,uint16 rate,address treasury,address buyback,address settler,address nextAdmin)',
  'function admin() view returns(address)',
  'function keeper() view returns(address)',
  'function residualRecipient() view returns(address)',
  'function builderSettler() view returns(address)',
  'function revision() view returns(uint256)',
  'function exitBps() view returns(uint16)',
])
export async function settings(client, vault, next) {
  if (!vault?.feeCollector || vault.asset.address) throw Error('A deployed BNB collector is required.')
  await attest(client, vault)
  const blockNumber = (await client.getBlock({ blockTag: 'latest' })).number
  const read = (functionName) =>
    client.readContract({
      address: functionName === 'exitBps' ? vault.address : vault.feeCollector,
      abi,
      functionName,
      blockNumber,
    })
  const [admin, treasury, buyback, settlement, exitBps, revision] = await Promise.all(
    ['admin', 'residualRecipient', 'keeper', 'builderSettler', 'exitBps', 'revision'].map(read),
  )
  const current = { revision: revision.toString(), exitBps, treasury, buyback, settlement, admin }
  if (!next) return current
  if (
    Object.keys(next).sort().join() !== Object.keys(current).sort().join() ||
    next.revision !== current.revision
  )
    throw Error('Unexpected fields or stale settings. Fetch the current settings again.')
  if (!Number.isInteger(next.exitBps) || next.exitBps < 0 || next.exitBps >= 10000)
    throw Error('Use 0–9999 basis points.')
  const addresses = ['treasury', 'buyback', 'settlement', 'admin'].map((k) => getAddress(next[k]))
  if (
    addresses.some((a) => [zeroAddress, vault.feeCollector, vault.address].includes(a)) ||
    new Set(addresses.slice(0, 3)).size !== 3
  )
    throw Error('Check role addresses.')
  const data = encodeFunctionData({
    abi,
    functionName: 'configure',
    args: [revision, next.exitBps, ...addresses],
  })
  const to = vault.feeCollector
  await client.call({ account: admin, to, data, blockTag: 'pending' })
  return { current, next, unsigned: { from: admin, to, value: '0x0', chainId: bscMainnet.id, data } }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = process.argv[2]
  const manifest = parseManifest(
    JSON.parse(readFileSync(new URL('../src/privacy/config.json', import.meta.url))),
  )
  const client = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(bscMainnet.rpc, {
      fetchFn: pacedRpc(),
      fetchOptions: { credentials: 'omit', redirect: 'error' },
    }),
  })
  console.log(
    JSON.stringify(
      await settings(
        client,
        manifest.vaults.find((v) => !v.asset.address),
        file ? JSON.parse(readFileSync(file)) : undefined,
      ),
      null,
      2,
    ),
  )
}
