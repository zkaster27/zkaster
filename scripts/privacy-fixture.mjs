// Disposable chain only. No external provider, funded account or wallet extension.
import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  encodeDeployData,
  getContractAddress,
  getAddress,
  keccak256,
  parseEther,
  stringToHex,
  zeroAddress,
  zeroHash,
} from 'viem'
import { build, preview } from 'vite'
import { operator, relayer, disposable, withAnvil } from '../contracts/scripts/with-anvil.mjs'
import { buildStealthVault, readArtifact } from '../contracts/scripts/build-stealth-vault.mjs'
import { parseManifest } from '../src/privacy/manifest.ts'
import { attest } from '../src/privacy/attestation.ts'
import { api } from '../server/api.mjs'
import { createPrivacy } from '../server/privacy.mjs'
import { verifyCeremony } from './ceremony.mjs'

const proofDir = resolve(process.argv[2] ?? 'output/ceremony/rehearsal')
const cache = resolve('output/ceremony/local-verified.json')
const port = process.env.STEALTH_WORKSPACE_TEST ? 5197 : 5198
export const origin = 'http://127.0.0.1:' + port
async function ceremony() {
  // Fast mode is for browser iteration against already verified local artifacts only.
  if (process.env.STEALTH_FAST_REHEARSAL === '1' && proofDir === resolve('output/ceremony/rehearsal')) {
    const c = JSON.parse(await readFile(cache))
    assert.equal(keccak256(c.verifierRuntime), c.verifierHash)
    assert.equal(keccak256(c.verifierCreation), c.verifierCreationHash)
    assert.equal(keccak256(await readFile(join(proofDir, 'vault.zkey'))), c.transcriptHash)
    return c
  }
  const result = await verifyCeremony(proofDir)
  if (proofDir === resolve('output/ceremony/rehearsal'))
    await writeFile(cache, JSON.stringify(result), { mode: 0o600 })
  return result
}
async function deploy(client, data) {
  const hash = await client.sendTransaction({ account: operator, data })
  const receipt = await client.waitForTransactionReceipt({ hash })
  assert.equal(receipt.status, 'success')
  const address = getAddress(receipt.contractAddress)
  const runtimeHash = keccak256(await client.getCode({ address }))
  return {
    address,
    deploy: hash,
    deployedBlock: String(receipt.blockNumber),
    blockHash: receipt.blockHash,
    runtimeHash,
    creationInputHash: keccak256(data),
  }
}
async function fixture(client, c) {
  assert.equal(await client.getChainId(), 31337)
  assert.match(client.transport.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const a = disposable(),
    b = disposable(),
    payout = disposable(),
    trading = disposable()
  await client.sendTransaction({ account: operator, to: a.address, value: parseEther('4') })
  const verifier = await deploy(client, c.verifierCreation)
  assert.equal(verifier.runtimeHash, c.verifierHash)
  const vault = buildStealthVault()
  const fee = readArtifact('FeeBurner')
  const next = getContractAddress({
    from: operator.address,
    nonce: BigInt(await client.getTransactionCount({ address: operator.address })) + 1n,
  })
  const burner = await deploy(
    client,
    encodeDeployData({
      abi: fee.abi,
      bytecode: fee.bytecode,
      args: [
        next,
        disposable().address,
        disposable().address,
        operator.address,
        zeroAddress,
        [zeroAddress, zeroAddress, 0, 0, zeroAddress],
      ],
    }),
  )
  async function deployVault(asset) {
    const args = [
      verifier.address,
      c.verifierHash,
      asset.address ?? zeroAddress,
      asset.codeHash ?? zeroHash,
      asset.address ? zeroAddress : burner.address,
      asset.address ? zeroHash : burner.runtimeHash,
      asset.address ? 0 : 50,
      31337n,
    ]
    const data = encodeDeployData({ abi: vault.abi, bytecode: vault.bytecode, args })
    const pin = await deploy(client, data)
    assert.equal(pin.runtimeHash, vault.runtimeHash)
    return {
      ...pin,
      asset,
      verifier: verifier.address,
      verifierHash: c.verifierHash,
      exitBps: asset.address ? 0 : 50,
      ...(asset.address ? {} : { feeCollector: burner.address, collectorHash: burner.runtimeHash }),
    }
  }
  const native = await deployVault({ symbol: 'BNB', decimals: 18 })
  execFileSync('forge', ['build', '--offline', '-j', '1', '--quiet', 'test/StealthFixtureAsset.sol'], {
    cwd: 'contracts',
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  })
  const asset = JSON.parse(await readFile('contracts/out/StealthFixtureAsset.sol/StealthFixtureAsset.json'))
  const token = await deploy(client, asset.bytecode.object)
  await client.writeContract({
    address: token.address,
    abi: asset.abi,
    account: operator,
    functionName: 'transfer',
    args: [a.address, 100000000n],
  })
  const vaults = [
    native,
    await deployVault({
      symbol: 'TESTUSD',
      decimals: 6,
      address: token.address,
      codeHash: token.runtimeHash,
    }),
  ]
  const config = {
    version: 1,
    chainId: 31337,
    vaults,
    relayAddress: relayer.address,
    artifacts: c.artifacts,
    reviewHash: keccak256(stringToHex('Disposable chain only. Not an audit.')),
    circuitHash: c.circuitHash,
    transcriptHash: c.transcriptHash,
  }
  const manifest = parseManifest(config, true)
  await Promise.all(manifest.vaults.map((v) => attest(client, v)))
  return { a, b, payout, trading, manifest, config, vault }
}
function bundle(config) {
  return {
    name: 'disposable-vault-pins',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('/src/') && /\.[jt]sx?$/.test(id))
        return code.replaceAll('https://fapi.asterdex.com', origin + '/fixture-aster')
    },
    load(id) {
      if (!id.endsWith('/src/privacy/bundle.ts')) return
      return (
        "import {parseManifest} from './manifest.ts';export const rehearsal=true;export const manifest=parseManifest(" +
        JSON.stringify(config) +
        ',true);export const enabled=true;'
      )
    },
  }
}
async function compile(folder, config) {
  const opts = {
    configFile: false,
    envFile: false,
    publicDir: false,
    cacheDir: join(folder, 'vite'),
    logLevel: 'error',
    build: { outDir: join(folder, 'site'), minify: true, reportCompressedSize: false },
    worker: { format: 'es', plugins: () => [bundle(config)] },
    define: { 'import.meta.env.STEALTH_PRIVATE': 'true' },
  }
  await build({ ...opts, plugins: [bundle(config)] })
  await Promise.all(
    [
      ['wasm', 'vault.wasm'],
      ['zkey', 'vault.zkey'],
      ['vkey', 'verification-key.json'],
    ].map(async ([tag, f]) => {
      const dest = join(folder, 'site/assets/proofs', config.artifacts[tag].sha256)
      await mkdir(dest, { recursive: true })
      await copyFile(join(proofDir, f), join(dest, f))
    }),
  )
  await copyFile('public/blindside.svg', join(folder, 'site', 'blindside.svg'))
  return opts
}
export async function exercise(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'stealth-browser-'))
  try {
    console.log('Checking local proof package')
    const c = await ceremony()
    await withAnvil(
      async (client) => {
        const f = await fixture(client, c)
        await client.request({ method: 'evm_setIntervalMining', params: [2] })
        console.log('Verified deployment on disposable chain')
        const config = await compile(dir, f.config)
        const mine = () => client.request({ method: 'anvil_mine', params: ['0x1'] })
        const mined = {
          ...client,
          async sendRawTransaction(values) {
            const hash = await client.sendRawTransaction(values)
            await mine()
            return hash
          },
        }
        const options = {
          origin,
          folder: dir,
          client: mined,
          manifest: f.manifest,
          account: relayer,
          perTransaction: parseEther('0.1'),
          perDay: parseEther('1'),
        }
        const privacy = createPrivacy(options)
        const markets = {
          tickers: () => ({
            at: Date.now(),
            data: Object.fromEntries(
              ['BNB', 'ASTER', 'BTC', 'ETH', 'SOL'].map((coin) => [coin, { mark: 50, change: 0, volume: 1 }]),
            ),
          }),
          trends: () => ({
            at: Date.now(),
            data: Object.fromEntries(
              ['BNB', 'ASTER', 'BTC', 'ETH', 'SOL'].map((coin) => [coin, Array(96).fill(50)]),
            ),
          }),
        }
        const handler = api({ origin, privacy, markets })
        const policy = (await readFile('Caddyfile', 'utf8'))
          .match(/Content-Security-Policy "([^"]+)"/)[1]
          .replace('https://bsc-dataseed.bnbchain.org', 'http://127.0.0.1:8545')
          .replace('https://public-bsc.nownodes.io', '')
          .replace('https://fapi.asterdex.com', '')
          .replace('wss://fstream.asterdex.com', '')
        const server = await preview({
          ...config,
          preview: {
            host: '127.0.0.1',
            port,
            strictPort: true,
            cors: false,
            headers: { 'Content-Security-Policy': policy },
          },
          plugins: [
            {
              name: 'disposable-private-api',
              configurePreviewServer(s) {
                s.middlewares.use(handler)
              },
            },
          ],
        })
        try {
          console.log('Private browser build ready')
          await fn({ ...f, client, dir, origin, relayer, privacy, options, mine })
        } finally {
          await server.close()
          privacy.close()
        }
      },
      { archive: true },
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
