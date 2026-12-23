import { poseidon2 } from 'poseidon-lite/poseidon2'
import { poseidon3 } from 'poseidon-lite/poseidon3'
import { poseidon5 } from 'poseidon-lite/poseidon5'
import { groth16 } from 'snarkjs'
import verificationKey from './verification-key.json'
import { createNote, FIELD, randomScalar } from './model'
import type { Note, Receipt, Request, Spend } from './model'

async function encode(domain: 'asset' | 'recipient', value: string) {
  const bytes = new TextEncoder().encode('bnb-demo/v1/' + domain + '/' + value)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return digest.reduce((x, byte) => (x << 8n) + BigInt(byte), 0n) % FIELD
}

function commitment(note: Note, asset: bigint) {
  return poseidon5([1, asset, note.amount, note.secret, note.blinding])
}

// The demo has a private, 16-leaf fixture per note, with 15 deterministic
// placeholders. These are not other depositors or an anonymity guarantee.
function localTree(note: Note, leaf: bigint) {
  let position = Number(BigInt(note.blinding) % 16n)
  let layer = Array.from({ length: 16 }, (_, i) => (i === position ? leaf : poseidon3([4, note.blinding, i])))
  const siblings: bigint[] = []
  const directions: number[] = []
  while (layer.length > 1) {
    siblings.push(layer[position ^ 1])
    directions.push(position & 1)
    layer = Array.from({ length: layer.length / 2 }, (_, i) => poseidon2([layer[2 * i], layer[2 * i + 1]]))
    position >>= 1
  }
  return { siblings, directions, root: layer[0].toString() }
}

async function verify(receipt: Receipt) {
  const asset = await encode('asset', receipt.asset)
  const recipient = await encode('recipient', receipt.recipient)
  const expected = poseidon5([3, asset, receipt.amount, recipient, receipt.salt])
  if (expected.toString() !== receipt.paymentCommitment) return false
  return groth16.verify(
    verificationKey,
    [receipt.root, receipt.nullifier, receipt.changeCommitment, receipt.paymentCommitment],
    receipt.proof,
  )
}

export async function run(request: Request): Promise<Spend | boolean> {
  if (request.kind === 'verify') return verify(request.receipt)
  const { note, amount, recipient, path } = request
  const asset = await encode('asset', note.asset)
  const leaf = commitment(note, asset)
  const { root, siblings, directions } = localTree(note, leaf)
  const salt = randomScalar()
  const change = createNote(note.asset, BigInt(note.amount) - amount)
  const { proof, publicSignals } = await groth16.fullProve(
    {
      asset,
      balance: note.amount,
      secret: note.secret,
      blinding: note.blinding,
      siblings,
      directions,
      amount,
      recipient: await encode('recipient', recipient),
      salt,
      changeSecret: change.secret,
      changeBlinding: change.blinding,
    },
    path + 'spend.wasm',
    path + 'spend.zkey',
    undefined,
    undefined,
    { singleThread: true },
  )

  const receipt: Receipt = {
    version: 1,
    asset: note.asset,
    amount: amount.toString(),
    recipient,
    salt,
    root,
    nullifier: poseidon3([2, note.secret, leaf]).toString(),
    changeCommitment: commitment(change, asset).toString(),
    paymentCommitment: publicSignals[3],
    proof,
  }
  // Independently check the tree, nullifier and both commitments before
  // returning the new note to the caller for atomic persistence.
  if (!(await verify(receipt))) throw new Error('The generated proof did not verify.')
  return { receipt, change }
}
