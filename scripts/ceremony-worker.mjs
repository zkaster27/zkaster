// Private subprocess for the ceremony CLI. Limit curve workers on workstations.
// Entropy is generated in-process and is never placed on a command line.
import os from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createRequire, syncBuiltinESMExports } from 'node:module'
const count = Math.min(4, Number(process.env.STEALTH_PROOF_JOBS) || 2)
const cpus = os.cpus().slice(0, Math.max(1, Math.floor(count)))
os.cpus = () => cpus
syncBuiltinESMExports()
const root = fileURLToPath(new URL('../circuits/', import.meta.url))
const snark = createRequire(resolve(root, 'package.json'))('snarkjs')
const [action, ...argv] = process.argv.slice(2)
const logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {} }
async function fresh(path) {
  if (!path) throw Error('Missing output.')
  await access(path).then(
    () => {
      throw Error('Refusing to replace existing ceremony data.')
    },
    (e) => {
      if (e.code !== 'ENOENT') throw e
    },
  )
}
async function run() {
  if (action === 'setup') {
    await fresh(argv[2])
    if (!(await snark.zKey.newZKey(argv[0], argv[1], argv[2], logger))) throw Error('Setup failed.')
  } else if (action === 'verify') {
    if (!(await snark.zKey.verifyFromR1cs(argv[0], argv[1], argv[2], logger)))
      throw Error('Invalid circuit transcript.')
  } else if (action === 'contributions') {
    const { readBinFile } = createRequire(resolve(root, 'package.json'))('@iden3/binfileutils')
    const helpers = await import(
      new URL('../circuits/node_modules/snarkjs/src/zkey_utils.js', import.meta.url)
    )
    const { fd, sections } = await readBinFile(argv[0], 'zkey', 2)
    try {
      const key = await helpers.readHeader(fd, sections, false, { singleThread: true })
      if (key.protocol !== 'groth16' || key.nPublic !== 9) throw Error('Unexpected circuit.')
      const meta = await helpers.readMPCParams(fd, key.curve, sections)
      console.log(
        JSON.stringify(
          meta.contributions.map((c) => {
            const hash = createHash('blake2b512')
            helpers.hashPubKey(hash, key.curve, c)
            return { name: c.name, type: c.type, hash: hash.digest('hex') }
          }),
        ),
      )
    } finally {
      await fd.close()
    }
  } else if (action === 'contribute') {
    await fresh(argv[1])
    const entropy = randomBytes(64)
    try {
      await snark.zKey.contribute(argv[0], argv[1], argv[2], entropy.toString('hex'), logger)
    } finally {
      entropy.fill(0)
    }
  } else if (action === 'export') {
    const template = await readFile(
      resolve(root, 'node_modules/snarkjs/templates/verifier_groth16_bn128.sol.ejs'),
      'utf8',
    )
    const vk = await snark.zKey.exportVerificationKey(argv[0])
    const source = await snark.zKey.exportSolidityVerifier(argv[0], { groth16: template })
    await writeFile(argv[1], JSON.stringify(vk, null, 2) + '\n', { flag: 'wx' })
    await writeFile(argv[2], source, { flag: 'wx' })
  } else if (action === 'verify-phase1') {
    if (!(await snark.powersOfTau.verify(argv[0], logger))) throw Error('Invalid public parameters.')
  } else throw Error('Unsupported phase.')
}
try {
  await run()
  process.exit(0)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
