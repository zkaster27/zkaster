// Exercise the production constructor and release checks on a disposable local chain.
// All transactions use Anvil impersonation. No signed mainnet transaction is produced.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { encodeDeployData, getAddress, getContractAddress, keccak256, zeroAddress, zeroHash } from 'viem'
import { withAnvil, operator, disposable } from '../contracts/scripts/with-anvil.mjs'
import { buildStealthVault, readArtifact } from '../contracts/scripts/build-stealth-vault.mjs'
import { BNB_EXIT_BPS } from '../contracts/scripts/stealth-plan.mjs'
import { verifyCeremony } from './ceremony.mjs'
import { bscMainnet } from '../src/bsc.ts'
import { parseManifest } from '../src/privacy/manifest.ts'
import { attest } from '../src/privacy/attestation.ts'

const folder = process.argv[2]
if (!folder || process.argv.length !== 3) throw Error('Pass the finalized ceremony directory.')
const ceremony = await verifyCeremony(folder, { reviewed: true })
await Promise.all(
  Object.entries({ wasm: 'vault.wasm', zkey: 'vault.zkey', vkey: 'verification-key.json' }).map(
    async ([id, name]) => {
      const bytes = await readFile(new URL('../public/privacy-assets/' + name, import.meta.url))
      assert.equal(createHash('sha256').update(bytes).digest('hex'), ceremony.artifacts[id].sha256)
    },
  ),
)
const vault = buildStealthVault()
const collector = readArtifact('FeeBurner')
await withAnvil(
  async (client) => {
    assert.match(client.transport.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    const rpc = (method, ...params) => client.request({ method, params })
    const from = operator.address
    await rpc('anvil_setChainId', bscMainnet.id)
    assert.equal(Number(await rpc('eth_chainId')), bscMainnet.id)
    await rpc('anvil_impersonateAccount', from)
    async function deploy(name, data) {
      const hash = await rpc('eth_sendTransaction', { from, data, gas: '0xf00000' })
      const receipt = await client.waitForTransactionReceipt({ hash })
      assert.equal(receipt.status, 'success', name)
      const address = getAddress(receipt.contractAddress)
      const code = await client.getCode({ address })
      console.log(name, 'deployed locally. Gas used', String(receipt.gasUsed))
      return {
        address,
        deploy: hash,
        deployedBlock: String(receipt.blockNumber),
        blockHash: receipt.blockHash,
        creationInputHash: keccak256(data),
        runtimeHash: keccak256(code),
      }
    }
    const verifier = await deploy('Verifier', ceremony.verifierCreation)
    assert.equal(verifier.runtimeHash, ceremony.verifierHash)
    const next = getContractAddress({
      from,
      nonce: BigInt(await client.getTransactionCount({ address: from })) + 1n,
    })
    const fees = await deploy(
      'Collector',
      encodeDeployData({
        abi: collector.abi,
        bytecode: collector.bytecode,
        args: [
          next,
          disposable().address,
          disposable().address,
          from,
          zeroAddress,
          [zeroAddress, zeroAddress, 0, 0, zeroAddress],
        ],
      }),
    )
    const pin = await deploy(
      'BNB vault',
      encodeDeployData({
        abi: vault.abi,
        bytecode: vault.bytecode,
        args: [
          verifier.address,
          verifier.runtimeHash,
          zeroAddress,
          zeroHash,
          fees.address,
          fees.runtimeHash,
          BNB_EXIT_BPS,
          BigInt(bscMainnet.id),
        ],
      }),
    )
    assert.equal(pin.address, next)
    assert.equal(pin.runtimeHash, vault.runtimeHash)
    await rpc('anvil_stopImpersonatingAccount', from)
    await rpc('anvil_mine', '0x80')
    const manifest = parseManifest({
      version: 1,
      chainId: bscMainnet.id,
      audit: 'unaudited',
      setup: 'multiple-contributions',
      circuitHash: ceremony.circuitHash,
      transcriptHash: ceremony.transcriptHash,
      artifacts: ceremony.artifacts,
      vaults: [
        {
          ...pin,
          verifier: verifier.address,
          verifierHash: verifier.runtimeHash,
          asset: { symbol: 'BNB', decimals: 18 },
          feeCollector: fees.address,
          collectorHash: fees.runtimeHash,
          exitBps: BNB_EXIT_BPS,
        },
      ],
    })
    await attest(client, manifest.vaults[0])
    console.log('Verified the local chain 56 release with the packaged proof files. No mainnet deployment.')
  },
  { archive: true },
)
