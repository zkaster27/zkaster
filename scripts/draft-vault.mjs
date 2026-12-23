import { bscMainnet } from '../src/bsc.ts'
// Build an unsigned, human-reviewable deployment plan from public project inputs.
// No wallet, signing client or transaction submission capability.
import { readFile, lstat, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPublicClient, getAddress, http, isAddress, keccak256, zeroAddress } from 'viem'
import { buildStealthVault, readArtifact } from '../contracts/scripts/build-stealth-vault.mjs'
import { check, encodeCandidate, predicted, validatePlan } from '../contracts/scripts/stealth-plan.mjs'
import { verifyCeremony } from './ceremony.mjs'

const now = () => Math.floor(Date.now() / 1000)
function requireInputs(input) {
  check(
    input &&
      Object.keys(input).sort().join(',') ===
        (input.setup === undefined
          ? 'asset,collector,deployer,exitBps,expires,stage,verifier'
          : 'asset,collector,deployer,exitBps,expires,setup,stage,verifier'),
    'expected project inputs',
  )
  check(
    typeof input.deployer === 'string' && isAddress(input.deployer) && input.deployer !== zeroAddress,
    'deployer',
  )
  check(['verifier', 'collector', 'vault'].includes(input.stage), 'stage')
  check(
    input.collector === null || !Object.hasOwn(input.collector, 'creationHash'),
    'collector hash must be derived from the compiled code',
  )
}
export function draftVault({ input, reviewer, nonce, at, report, ceremony, vault, collector }) {
  requireInputs(input)
  if (input.setup !== undefined) check(report === null, 'unexpected review report')
  else
    check(
      report.subarray(0, 5).toString() === '%PDF-' && report.length <= 64 * 1024 * 1024,
      'independent review file',
    )
  check(Number.isSafeInteger(nonce) && nonce >= 0, 'deployer nonce')
  const plan = {
    stage: input.stage,
    chainId: bscMainnet.id,
    deployer: getAddress(input.deployer),
    nonce,
    expectedAddress: predicted(input.deployer, nonce),
    expires: input.expires,
    ...(input.setup !== undefined
      ? { reviewHash: null, setup: input.setup }
      : { reviewHash: keccak256(report) }),
    circuitHash: ceremony.circuitHash,
    transcriptHash: ceremony.transcriptHash,
    verifierHash: ceremony.verifierHash,
    verifierCreationHash: keccak256(ceremony.verifierCreation),
    vaultRuntimeHash: vault.runtimeHash,
    vaultCreationHash: vault.creationHash,
    verifier: input.verifier,
    asset: input.asset,
    exitBps: input.exitBps,
    collector: input.collector ? { creationHash: collector.creationHash, ...input.collector } : null,
  }
  const config = { plan, signature: null }
  validatePlan(config, reviewer, at)
  encodeCandidate(plan, ceremony, vault, collector)
  return config
}
async function main() {
  const [folder, file, reviewer, output, ...extra] = process.argv.slice(2)
  check(
    folder && file && reviewer && output && !extra.length,
    'usage: draft-vault.mjs <ceremony-dir> <inputs.json> <trusted-reviewer> <new-plan.json>',
  )
  const reportPath = join(resolve(folder), 'vault-review.pdf')
  const spec = await lstat(file)
  check(spec.isFile() && spec.size <= 65536, 'input size')
  const input = JSON.parse(await readFile(file, 'utf8'))
  requireInputs(input)
  const self = input.setup !== undefined
  check(
    isAddress(reviewer) && (getAddress(reviewer) === getAddress(input.deployer)) === self,
    'release signer',
  )
  let report = null
  if (!self) {
    const pdf = await lstat(reportPath)
    check(pdf.isFile() && pdf.size <= 64 * 1024 * 1024, 'review size')
    report = await readFile(reportPath)
  }
  const ceremony = await verifyCeremony(folder, { reviewed: input.setup !== 'single-machine' })
  const vault = buildStealthVault()
  const collector = input.collector ? readArtifact('FeeBurner') : undefined
  const client = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(bscMainnet.rpc, {
      retryCount: 1,
      timeout: 15000,
      fetchOptions: { credentials: 'omit', redirect: 'error' },
    }),
  })
  const address = getAddress(input.deployer)
  const [chain, nonce, pending] = await Promise.all([
    client.getChainId(),
    client.getTransactionCount({ address, blockTag: 'latest' }),
    client.getTransactionCount({ address, blockTag: 'pending' }),
  ])
  check(chain === bscMainnet.id && nonce === pending, 'chain or outstanding wallet transaction')
  const config = draftVault({ input, reviewer, nonce, at: now(), report, ceremony, vault, collector })
  await writeFile(output, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(
    'Created unsigned ' + input.stage + ' plan for BNB Smart Chain address ' + config.plan.expectedAddress,
  )
  console.log('Check the deployment policy and run the review command before requesting a signature.')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch((e) => {
    console.error(
      e.message?.startsWith('Vault plan rejected:') || e.message?.startsWith('Ceremony check failed:')
        ? e.message
        : 'Could not prepare the plan. Check the input files, new output path and BNB Smart Chain connection.',
    )
    process.exitCode = 1
  })
