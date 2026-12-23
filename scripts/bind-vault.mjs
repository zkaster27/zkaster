import { bscMainnet } from '../src/bsc.ts'
import { pacedRpc } from '../src/privacy/rpc.ts'
// Read-only RPC verification. emit writes a staging directory. install copies only
// the public pins and proof material, never a deployment plan or review document.
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, rename, lstat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createPublicClient, getAddress, http, isAddress, zeroAddress } from 'viem'
import { verifyCeremony } from './ceremony.mjs'
import { verifyDeployment, verifySignedPlan } from '../contracts/scripts/prepare-stealth-vault.mjs'
import { parseManifest } from '../src/privacy/manifest.ts'
import { attest } from '../src/privacy/attestation.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const names = { wasm: 'vault.wasm', zkey: 'vault.zkey', vkey: 'verification-key.json' }
function check(ok, message) {
  if (!ok) throw Error('Release rejected: ' + message)
}
function address(value) {
  check(
    typeof value === 'string' && isAddress(value) && value.toLowerCase() !== zeroAddress,
    'invalid wallet address',
  )
  return getAddress(value)
}
async function load(path) {
  const s = await lstat(path)
  check(s.isFile() && s.size > 0 && s.size <= 1024 * 1024, 'invalid input file')
  return JSON.parse(await readFile(path, 'utf8'))
}
const readable = (value) => JSON.stringify(value, null, 2) + '\n'
async function checkProofFiles(folder, pins) {
  return Promise.all(
    Object.entries(names).map(async ([tag, name]) => {
      const path = join(folder, name)
      const stat = await lstat(path)
      check(stat.isFile() && stat.size === pins[tag].bytes, 'proof length ' + tag)
      const file = await readFile(path)
      check(createHash('sha256').update(file).digest('hex') === pins[tag].sha256, 'proof digest ' + tag)
      return { name, file }
    }),
  )
}
export function composeManifest(ceremony, verified, reviewer, relay) {
  check(verified.length > 0, 'no vaults supplied')
  const blocked = new Set([address(reviewer)])
  const vaults = verified.map(({ candidate, receipt }) => {
    const p = candidate.plan
    check(p.stage === 'vault' && p.chainId === bscMainnet.id, 'only vault deployment plans can be listed')
    check(p.reviewHash === verified[0].candidate.plan.reviewHash, 'review reports differ')
    for (const value of [
      p.deployer,
      p.collector?.builderSettler,
      p.collector?.keeper,
      p.collector?.residualRecipient,
    ]) {
      if (value) blocked.add(address(value))
    }
    const fees = p.collector?.deployed
    return {
      address: address(p.expectedAddress),
      deploy: receipt.transactionHash,
      deployedBlock: String(receipt.blockNumber),
      blockHash: receipt.blockHash,
      creationInputHash: candidate.creationInputHash,
      runtimeHash: candidate.runtimeHash,
      verifier: address(p.verifier.address),
      verifierHash: ceremony.verifierHash,
      asset: p.asset
        ? {
            symbol: p.asset.symbol,
            decimals: p.asset.decimals,
            address: address(p.asset.address),
            codeHash: p.asset.codeHash,
          }
        : { symbol: 'BNB', decimals: 18 },
      exitBps: p.exitBps,
      ...(fees ? { feeCollector: address(fees.address), collectorHash: fees.codeHash } : {}),
    }
  })
  const relayAddress = relay ? address(relay) : undefined
  check(!relayAddress || !blocked.has(relayAddress), 'use a separate relay signer')
  const raw = {
    version: 1,
    chainId: bscMainnet.id,
    ...(verified[0].candidate.plan.reviewHash === null
      ? { audit: 'unaudited', setup: verified[0].candidate.plan.setup }
      : { reviewHash: verified[0].candidate.plan.reviewHash }),
    circuitHash: ceremony.circuitHash,
    transcriptHash: ceremony.transcriptHash,
    artifacts: ceremony.artifacts,
    ...(relayAddress ? { relayAddress } : {}),
    vaults,
  }
  parseManifest(raw)
  return raw
}
export function preserveListedVaults(existing, next) {
  const before = parseManifest(existing),
    after = parseManifest(next)
  if (!before.vaults.length) return
  check(
    before.transcriptHash === after.transcriptHash && before.circuitHash === after.circuitHash,
    'an existing proof release cannot be silently replaced',
  )
  for (const old of before.vaults) {
    const current = after.vaults.find((v) => v.deploy === old.deploy)
    check(
      current &&
        current.address === old.address &&
        current.blockHash === old.blockHash &&
        current.creationInputHash === old.creationInputHash &&
        current.runtimeHash === old.runtimeHash &&
        current.asset.address === old.asset.address,
      'an existing vault would be dropped or replaced',
    )
  }
}
async function bind(folder, input, reviewer) {
  const data = await load(input)
  check(
    data &&
      Array.isArray(data.deployments) &&
      data.deployments.length &&
      data.deployments.length <= 32 &&
      Object.keys(data).every((k) => ['deployments', 'relayAddress'].includes(k)),
    'expected deployments and optional relayAddress',
  )
  const single = data.deployments.every(
    (item) => item.approval?.plan?.reviewHash === null && item.approval?.plan?.setup === 'single-machine',
  )
  const ceremony = await verifyCeremony(folder, { reviewed: !single })
  const client = createPublicClient({
    transport: http(bscMainnet.rpc, {
      fetchFn: pacedRpc(),
      retryCount: 1,
      timeout: 12000,
      fetchOptions: { redirect: 'error' },
    }),
    cacheTime: 0,
    ccipRead: false,
  })
  check((await client.getChainId()) === bscMainnet.id, 'wrong RPC chain')
  const verified = []
  for (const item of data.deployments) {
    check(
      item &&
        Object.keys(item).sort().join(',') === 'approval,transaction' &&
        /^0x[a-f0-9]{64}$/.test(item.transaction),
      'deployment evidence',
    )
    const mined = await client.getTransactionReceipt({ hash: item.transaction })
    const block = await client.getBlock({ blockNumber: mined.blockNumber })
    const candidate = await verifySignedPlan(folder, item.approval, reviewer, {
      at: Number(block.timestamp),
      ceremony,
    })
    const { receipt } = await verifyDeployment(client, candidate, item.transaction)
    check(receipt.blockHash === block.hash, 'deployment reorganization')
    verified.push({ candidate, receipt })
  }
  const raw = composeManifest(ceremony, verified, reviewer, data.relayAddress)
  const manifest = parseManifest(raw)
  for (const v of manifest.vaults) await attest(client, v)
  if (manifest.relayAddress)
    check(!(await client.getCode({ address: manifest.relayAddress })), 'relay must be a dedicated EOA')
  const files = await checkProofFiles(folder, ceremony.artifacts)
  return { files, raw }
}
async function main() {
  const [command, folder, input, trusted, dest, ...rest] = process.argv.slice(2)
  check(
    ['check', 'emit', 'install'].includes(command) &&
      folder &&
      input &&
      trusted &&
      !rest.length &&
      (command === 'emit' ? !!dest : dest === undefined),
    'use check|emit|install <ceremony folder> <deployment-evidence.json> <trusted reviewer> [new staging folder for emit]',
  )
  const { raw, files } = await bind(resolve(folder), resolve(input), address(trusted))
  if (command === 'emit') {
    const dir = resolve(dest)
    await mkdir(dir, { mode: 0o700 })
    await Promise.all(files.map(({ name, file }) => writeFile(join(dir, name), file, { flag: 'wx' })))
    await writeFile(join(dir, 'config.json'), readable(raw), { flag: 'wx' })
  } else if (command === 'install') {
    const path = join(root, 'src/privacy/config.json')
    const before = await load(path)
    preserveListedVaults(before, raw)
    const dir = join(root, 'public/privacy-assets')
    await mkdir(dir, { recursive: true })
    check((await lstat(dir)).isDirectory(), 'unsafe asset folder')
    for (const { name, file } of files) {
      const p = join(dir, name)
      try {
        await writeFile(p, file, { flag: 'wx' })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        check(
          (await lstat(p)).isFile() && (await readFile(p)).equals(file),
          'asset would be replaced: ' + name,
        )
      }
    }
    await checkProofFiles(dir, raw.artifacts)
    const temp = path + '.' + process.pid + '.tmp'
    await writeFile(temp, readable(raw), { flag: 'wx' })
    check(readable(await load(path)) === readable(before), 'manifest changed during installation')
    await rename(temp, path)
  }
  console.log(readable(raw))
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  main().catch((e) => {
    console.error(e.shortMessage ?? e.message)
    process.exitCode = 1
  })
}
