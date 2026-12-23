// Uses the same browser proof module under Vite SSR with Node's Web Crypto.
// Only public, synthetic receipts leave the prover. Never supply an actual user note.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { withProver } from './with-prover.mjs'

const fixture = 'contracts/test/fixtures/spend.json'
const checkOnly = process.argv.includes('--check')

async function createReceipts({ createNote, proveSpend }) {
  const unit = 10n ** 18n
  const note = createNote('BNB', 2n * unit)
  const { receipt: first } = await proveSpend(note, unit, '0x1111111111111111111111111111111111111111')
  const { receipt: second } = await proveSpend(note, unit / 2n, '0x2222222222222222222222222222222222222222')
  return { first, second }
}

async function generate(engine) {
  const { verifyReceipt } = engine
  const { first, second } = checkOnly
    ? JSON.parse(readFileSync(fixture, 'utf8'))
    : await createReceipts(engine)
  assert.equal(await verifyReceipt(first), true)
  assert.equal(await verifyReceipt(second), true)
  assert.equal(await verifyReceipt({ ...first, amount: second.amount }), false)
  assert.equal(await verifyReceipt({ ...first, recipient: second.recipient }), false)
  assert.equal(first.root, second.root)
  assert.equal(first.nullifier, second.nullifier)
  assert.notEqual(first.paymentCommitment, second.paymentCommitment)
  if (checkOnly) {
    console.log('Both local fixture receipts verified against the app key.')
    return
  }

  mkdirSync('contracts/src/generated', { recursive: true })
  mkdirSync('contracts/test/fixtures', { recursive: true })
  execFileSync('node_modules/.bin/snarkjs', [
    'zkey', 'export', 'solidityverifier', 'public/proofs/spend.zkey',
    'contracts/src/generated/Groth16Verifier.sol',
  ], { stdio: 'inherit' })
  writeFileSync(fixture, JSON.stringify({ first, second }, null, 2) + '\n')
}

try {
  await withProver(generate)
  // snarkjs may retain a pool of verification workers after its last call.
  process.exit(0)
} catch (error) {
  console.error(error)
  process.exit(1)
}
