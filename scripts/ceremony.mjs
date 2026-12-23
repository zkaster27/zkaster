// Circuit-specific, repeatable phase 2. This program never deploys or signs a transaction.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { keccak256 } from 'viem'

const root = fileURLToPath(new URL('../', import.meta.url)),
  circuits = join(root, 'circuits')
const phase1 =
  'eeefbcf7c3803b523c94112023c7ff89558f9b8e0cf5d6cdcba3ade60f168af4a181c9c21774b94fbae6c90411995f7d854d02ebd93fb66043dbb06f17a831c1'
const pathFor = (dir, n) => join(dir, n === 0 ? 'genesis.zkey' : 'round-' + n + '.zkey')
const run = promisify(execFile)
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  RAYON_NUM_THREADS: '1',
  STEALTH_PROOF_JOBS: process.env.STEALTH_PROOF_JOBS ?? '2',
}
const worker = async (...args) =>
  (
    await run(process.execPath, [join(root, 'scripts/ceremony-worker.mjs'), ...args], {
      env,
      maxBuffer: 1024 * 1024 * 4,
    })
  ).stdout
const output = (p, content) => writeFile(p, content, { flag: 'wx', mode: 0o600 })
const copy = (a, b) => copyFile(a, b, constants.COPYFILE_EXCL)
const json = (o) => JSON.stringify(o, null, 2) + '\n'
function check(value, label) {
  if (!value) throw Error('Ceremony check failed: ' + label)
}
async function bytes(file, max = 67108864) {
  const stat = await lstat(file)
  check(stat.isFile() && stat.size > 0 && stat.size <= max, 'unexpected file type or size in ' + file)
  return readFile(file)
}
const digest = (data, type = 'sha256') => createHash(type).update(data).digest('hex')
const pin = (data) => ({ bytes: data.length, sha256: digest(data) })
const keyHash = async (path) => keccak256(await bytes(path))
async function verifyParameters(path) {
  const data = await bytes(path, 18957464)
  check(
    data.length === 18957464 && digest(data, 'blake2b512') === phase1,
    'expected the published Powers of Tau 14 parameters',
  )
}
async function compile(dir) {
  const files = await Promise.all(
    ['circom2', 'snarkjs', 'circomlib'].map(
      async (name) =>
        JSON.parse(await readFile(join(circuits, 'node_modules', name, 'package.json'), 'utf8')).version,
    ),
  )
  check(
    files.join(',') === '0.2.23,0.8.0,2.0.5',
    'install the locked circuit toolchain with npm ci in circuits/',
  )
  await run(
    join(circuits, 'node_modules/.bin/circom2'),
    ['vault3.circom', '-l', 'node_modules', '--r1cs', '--wasm', '--O2', '-o', relative(circuits, dir)],
    { cwd: circuits, env },
  )
  const [r1cs, wasm] = await Promise.all([
    bytes(join(dir, 'vault3.r1cs')),
    bytes(join(dir, 'vault3_js/vault3.wasm')),
  ])
  return { r1cs, wasm }
}
async function temporary(fn, base = tmpdir()) {
  const path = await mkdtemp(join(base, 'stealth-ceremony-'))
  try {
    return await fn(path)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
}
async function checkCircuit(folder) {
  const [expected, r1cs, wasm] = await Promise.all([
    temporary(compile, circuits),
    bytes(join(folder, 'vault.r1cs')),
    bytes(join(folder, 'vault.wasm')),
    verifyParameters(join(folder, 'phase1.ptau')),
  ])
  check(
    expected.r1cs.equals(r1cs) && expected.wasm.equals(wasm),
    'circuit or witness generator differs from source',
  )
  return { circuitHash: keccak256(r1cs), wasm: pin(wasm) }
}
async function checkTranscript(folder, key, rounds, requireMultiple = false) {
  const transcriptHash = await keyHash(key)
  const contributions = JSON.parse(await worker('contributions', key))
  check(
    Array.isArray(contributions) && contributions.length === rounds && rounds >= 0 && rounds <= 512,
    'unexpected contribution count',
  )
  check(
    contributions.every(
      (c) =>
        c.type === 0 &&
        /^[a-f0-9]{128}$/.test(c.hash) &&
        typeof c.name === 'string' &&
        /^[A-Za-z0-9 ._-]{1,60}$/.test(c.name),
    ),
    'only named random contributions accepted',
  )
  check(new Set(contributions.map((c) => c.hash)).size === rounds, 'duplicate contribution')
  if (requireMultiple) check(rounds >= 2, 'independent contribution outstanding')
  await worker('verify', join(folder, 'vault.r1cs'), join(folder, 'phase1.ptau'), key)
  check((await keyHash(key)) === transcriptHash, 'transcript changed during verification')
  return { contributions, transcriptHash }
}
async function latest(folder) {
  const indexes = (await readdir(folder))
    .filter((f) => /^round-[1-9][0-9]*\.zkey$/.test(f))
    .map((f) => Number(f.slice(6, -5)))
    .sort((a, b) => a - b)
  check(
    indexes.every((n, i) => n === i + 1),
    'missing ceremony round',
  )
  return indexes.length
}
async function ensureOpen(folder) {
  const names = await readdir(folder)
  check(
    !['ceremony.json', 'vault.zkey', 'verification-key.json', 'verifier.sol'].some((f) => names.includes(f)),
    'already finalized or incomplete export, use an open copy',
  )
}
async function init(folder, source) {
  await verifyParameters(source)
  await mkdir(dirname(folder), { recursive: true })
  await mkdir(folder, { mode: 0o700 })
  const { r1cs, wasm } = await temporary(compile, circuits)
  await Promise.all([
    output(join(folder, 'vault.wasm'), wasm),
    output(join(folder, 'vault.r1cs'), r1cs),
    copy(source, join(folder, 'phase1.ptau')),
  ])
  await worker('setup', join(folder, 'vault.r1cs'), join(folder, 'phase1.ptau'), pathFor(folder, 0))
  return { circuitHash: keccak256(r1cs), phase1, rounds: 0 }
}
async function contribute(folder, label) {
  check(
    typeof label === 'string' && /^[A-Za-z0-9 ._-]{1,60}$/.test(label) && label.trim() === label,
    'a short public participant label is required',
  )
  await ensureOpen(folder)
  const n = await latest(folder)
  const circuit = await checkCircuit(folder)
  const before = await checkTranscript(folder, pathFor(folder, n), n)
  return temporary(async (temp) => {
    const dest = join(temp, 'contribution.zkey')
    await worker('contribute', pathFor(folder, n), dest, label)
    const after = await checkTranscript(folder, dest, n + 1)
    check(
      after.contributions.slice(0, n).every((v, i) => v.hash === before.contributions[i].hash),
      'unexpected previous contribution',
    )
    await link(dest, pathFor(folder, n + 1))
    return { ...circuit, ...after }
  }, folder)
}
async function exportVerifier(temp, key) {
  const vkey = join(temp, 'verification-key.json'),
    source = join(temp, 'src/Verifier.sol')
  await mkdir(join(temp, 'src'))
  await worker('export', key, vkey, source)
  const [vk, sol] = await Promise.all([bytes(vkey, 65536), bytes(source, 65536)])
  const parsed = JSON.parse(vk)
  check(
    parsed.protocol === 'groth16' &&
      parsed.curve === 'bn128' &&
      parsed.nPublic === 9 &&
      parsed.IC.length === 10,
    'verification key shape',
  )
  await output(
    join(temp, 'foundry.toml'),
    '[profile.default]\nsolc_version="0.8.28"\nevm_version="cancun"\noptimizer=true\noptimizer_runs=200\n',
  )
  await run('forge', ['build', '--offline', '-j', '1', '--quiet'], { env, cwd: temp })
  const artifact = JSON.parse(await bytes(join(temp, 'out/Verifier.sol/Groth16Verifier.json')))
  check(
    artifact.metadata.compiler.version === '0.8.28+commit.7893614a' &&
      artifact.metadata.settings.evmVersion === 'cancun' &&
      artifact.metadata.settings.optimizer.runs === 200,
    'verifier toolchain',
  )
  check(
    artifact.abi
      .find((f) => f.name === 'verifyProof')
      ?.inputs.map((i) => i.type)
      .join(',') === 'uint256[2],uint256[2][2],uint256[2],uint256[9]',
    'verifier ABI',
  )
  const verifierCreation = artifact.bytecode.object,
    verifierRuntime = artifact.deployedBytecode.object
  check(
    [verifierCreation, verifierRuntime].every((b) => /^0x([a-f0-9]{2})+$/.test(b) && b.length < 49155),
    'invalid verifier bytecode',
  )
  return { vk, sol, verifierRuntime, verifierCreation }
}
async function release(folder, reviewed, finalizing) {
  const n = await latest(folder)
  check(n > 0, 'at least one contribution required')
  const key = finalizing ? pathFor(folder, n) : join(folder, 'vault.zkey')
  const circuit = await checkCircuit(folder)
  const { contributions, transcriptHash } = await checkTranscript(folder, key, n, reviewed)
  if (!finalizing)
    check((await keyHash(pathFor(folder, n))) === transcriptHash, 'final key differs from last round')
  const { vk, sol, verifierCreation, verifierRuntime } = await temporary((tmp) => exportVerifier(tmp, key))
  const zkey = await bytes(key)
  check(keccak256(zkey) === transcriptHash, 'key changed during export')
  const manifest = {
    version: 1,
    phase1,
    circuitHash: circuit.circuitHash,
    transcriptHash,
    contributions,
    verifierHash: keccak256(verifierRuntime),
    verifierCreationHash: keccak256(verifierCreation),
    sourceHash: keccak256(sol),
    artifacts: { wasm: circuit.wasm, zkey: pin(zkey), vkey: pin(vk) },
  }
  const files = [
    ['vault.zkey', zkey],
    ['verification-key.json', vk],
    ['verifier.sol', sol],
    ['ceremony.json', Buffer.from(json(manifest))],
  ]
  if (finalizing) {
    for (const [file, data] of files) await output(join(folder, file), data)
  } else {
    await Promise.all(
      files.map(async ([file, data]) =>
        check((await bytes(join(folder, file))).equals(data), 'derived file mismatch: ' + file),
      ),
    )
  }
  return { ...manifest, verifierCreation, verifierRuntime }
}
// This checks transcript validity and a minimum number of random contributions.
// The reviewer independently confirms participants and the report, not just a count.
export async function verifyCeremony(folder, { reviewed = false } = {}) {
  return release(resolve(folder), reviewed, false)
}
export async function inspectRound(folder) {
  folder = resolve(folder)
  await ensureOpen(folder)
  const n = await latest(folder)
  const circuit = await checkCircuit(folder)
  return { ...circuit, ...(await checkTranscript(folder, pathFor(folder, n), n)) }
}
async function main() {
  const [action, path, arg, ...extra] = process.argv.slice(2)
  if (!path || extra.length)
    throw Error(
      'Usage: node scripts/ceremony.mjs init|inspect|contribute|finalize|verify|phase1 <path> [public-parameters-or-participant-name]',
    )
  const folder = resolve(path)
  if (action === 'init' && arg) return init(folder, resolve(arg))
  if (action === 'contribute') return contribute(folder, arg)
  if (arg) throw Error('Unexpected argument.')
  if (action === 'inspect') return inspectRound(folder)
  if (action === 'phase1') {
    await verifyParameters(folder)
    await worker('verify-phase1', folder)
    return { phase1, verified: true }
  }
  if (action === 'finalize') {
    await ensureOpen(folder)
    return release(folder, false, true)
  }
  if (action === 'verify') return verifyCeremony(folder)
  throw Error('Unknown action.')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  main()
    .then((value) => {
      const { verifierRuntime, verifierCreation, ...report } = value
      console.log(json(report))
    })
    .catch((e) => {
      console.error(e.message)
      process.exitCode = 1
    })
}
