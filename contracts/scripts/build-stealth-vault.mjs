// Offline compilation. No proving key, RPC, signing material or deployment.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { keccak256 } from 'viem'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '../output/vault-contract')
const requireArtifact = (ok, label) => {
  if (!ok) throw Error('Stealth vault build rejected: ' + label)
}

export function readArtifact(name) {
  if (!['StealthVault', 'FeeBurner'].includes(name)) throw Error('Unsupported artifact.')
  const a = JSON.parse(readFileSync(join(root, 'out', name + '.sol', name + '.json'), 'utf8'))
  const { compiler, settings } = a.metadata
  requireArtifact(compiler.version === '0.8.28+commit.7893614a', 'compiler')
  requireArtifact(
    settings.evmVersion === 'cancun' && settings.optimizer.enabled && settings.optimizer.runs === 200,
    'optimizer and target',
  )
  requireArtifact(settings.compilationTarget['src/' + name + '.sol'] === name, 'compilation target')
  const bytecode = a.bytecode.object,
    runtime = a.deployedBytecode.object
  for (const [bytes, max] of [
    [bytecode, 49152],
    [runtime, 24576],
  ]) {
    requireArtifact(
      /^0x(?:[0-9a-f]{2})+$/.test(bytes) && bytes.length <= 2 * max + 2,
      'bytecode length or unresolved links',
    )
  }
  if (name === 'StealthVault') {
    requireArtifact(
      !Object.keys(a.deployedBytecode.immutableReferences ?? {}).length,
      'unexpected immutable patch',
    )
    const shape = (entry) => entry?.inputs.map((input) => input.type).join(',')
    requireArtifact(
      shape(a.abi.find((item) => item.type === 'constructor')) ===
        'address,bytes32,address,bytes32,address,bytes32,uint16,uint256',
      'constructor',
    )
    requireArtifact(
      shape(a.abi.find((item) => item.name === 'transact')) ===
        'uint256[2],uint256[2][2],uint256[2],uint256[9],bytes,bytes',
      'proof signals',
    )
  }
  return {
    abi: a.abi,
    bytecode,
    runtime,
    creationHash: keccak256(bytecode),
    runtimeHash: keccak256(runtime),
    ...(name === 'FeeBurner' ? { immutableReferences: a.deployedBytecode.immutableReferences } : {}),
  }
}

export function buildStealthVault() {
  execFileSync(
    'forge',
    ['build', 'src/StealthVault.sol', 'src/FeeBurner.sol', '--offline', '--threads', '1', '--quiet'],
    {
      cwd: root,
      env: { HOME: process.env.HOME, PATH: process.env.PATH, RAYON_NUM_THREADS: '1' },
      stdio: 'pipe',
    },
  )
  return readArtifact('StealthVault')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const vault = buildStealthVault()
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'StealthVault.json'), JSON.stringify(vault, null, 2) + '\n')
  writeFileSync(
    join(output, 'FeeBurner.template.json'),
    JSON.stringify(readArtifact('FeeBurner'), null, 2) + '\n',
  )
  console.log('Unsigned candidate artifact saved in output/vault-contract/StealthVault.json')
  console.log('Creation code', vault.creationHash)
  console.log('Runtime code', vault.runtimeHash)
}
