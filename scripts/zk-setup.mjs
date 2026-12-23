// Regenerate the local demo artifacts. A fresh setup invalidates old receipts.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../circuits/', import.meta.url))
const build = mkdtempSync(join(base, '.build-'))
const output = join(base, '..', 'public', 'proofs')
const run = (tool, args, cwd = build) =>
  execFileSync(join(base, 'node_modules', '.bin', tool), args, { cwd, stdio: 'inherit' })
const snark = (...args) => run('snarkjs', args)
const entropy = () => '-e=' + randomBytes(64).toString('hex')

try {
  run('circom2', ['spend.circom', '-l', 'node_modules', '--r1cs', '--wasm', '--O2', '-o', relative(base, build)], base)
  snark('powersoftau', 'new', 'bn128', '12', 'initial.ptau')
  snark('powersoftau', 'contribute', 'initial.ptau', 'local.ptau', '--name=local-demo', entropy())
  snark('powersoftau', 'prepare', 'phase2', 'local.ptau', 'ready.ptau')
  snark('groth16', 'setup', 'spend.r1cs', 'ready.ptau', 'initial.zkey')
  snark('zkey', 'contribute', 'initial.zkey', 'spend.zkey', '--name=local-demo', entropy())
  snark('zkey', 'verify', 'spend.r1cs', 'ready.ptau', 'spend.zkey')
  snark('zkey', 'export', 'verificationkey', 'spend.zkey', 'verification-key.json')
  mkdirSync(output, { recursive: true })
  copyFileSync(join(build, 'spend_js', 'spend.wasm'), join(output, 'spend.wasm'))
  copyFileSync(join(build, 'spend.zkey'), join(output, 'spend.zkey'))
  copyFileSync(join(build, 'verification-key.json'), join(base, '..', 'src', 'proof', 'verification-key.json'))
} finally {
  rmSync(build, { recursive: true, force: true })
}
