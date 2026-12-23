import type { Groth16Proof } from 'snarkjs'

/** Private data. Encrypt as part of the local vault and never put in a receipt. */
export type Note = {
  asset: string
  amount: string
  secret: string
  blinding: string
}

/** All amounts are unsigned integers in asset base units. */
export type Receipt = {
  version: 1
  asset: string
  amount: string
  recipient: string
  salt: string
  root: string
  nullifier: string
  changeCommitment: string
  paymentCommitment: string
  proof: Groth16Proof
}

export type Spend = { change: Note; receipt: Receipt }
export type Request =
  | { kind: 'verify'; receipt: Receipt }
  | { kind: 'spend'; note: Note; amount: bigint; recipient: string; path: string }

export const LIMIT = 1n << 128n
export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

export function randomScalar(): string {
  // 248 random bits fit in the BN254 scalar field without modular reduction.
  const bytes = crypto.getRandomValues(new Uint8Array(31))
  return bytes.reduce((x, byte) => (x << 8n) + BigInt(byte), 0n).toString()
}

function decimal(x: unknown): x is string {
  return typeof x === 'string' && x.length <= 77 && /^(0|[1-9][0-9]*)$/.test(x)
}

function scalar(x: unknown): x is string {
  return decimal(x) && BigInt(x) < FIELD
}

function identifier(x: unknown, max: number): x is string {
  return typeof x === 'string' && x.length <= max && /^[!-~]+$/.test(x)
}

export function createNote(asset: string, amount: bigint): Note {
  if (!identifier(asset, 128)) throw new Error('Invalid note asset.')
  if (amount < 0n || amount >= LIMIT) throw new RangeError('Note amount out of range.')
  return { asset, amount: amount.toString(), secret: randomScalar(), blinding: randomScalar() }
}

export function checkSpend(note: Note, amount: bigint, recipient: string) {
  if (
    !identifier(note.asset, 128) ||
    !decimal(note.amount) ||
    BigInt(note.amount) >= LIMIT ||
    !scalar(note.secret) ||
    !scalar(note.blinding)
  )
    throw new Error('Invalid private note.')
  if (amount <= 0n || amount > BigInt(note.amount))
    throw new RangeError('Insufficient note balance or invalid amount.')
  if (!identifier(recipient, 512)) throw new Error('Invalid payment destination.')
}

function vector(x: unknown, length: number): x is string[] {
  return Array.isArray(x) && x.length === length && x.every(decimal)
}

// Reject malformed or oversized inputs before passing an untrusted link to snarkjs.
export function isReceipt(value: unknown): value is Receipt {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<Receipt>
  const proof = r.proof
  return (
    Object.keys(value).length === 10 &&
    r.version === 1 &&
    identifier(r.asset, 128) &&
    identifier(r.recipient, 512) &&
    decimal(r.amount) &&
    BigInt(r.amount) > 0n &&
    BigInt(r.amount) < LIMIT &&
    [r.salt, r.root, r.nullifier, r.changeCommitment, r.paymentCommitment].every(scalar) &&
    proof?.protocol === 'groth16' &&
    proof.curve === 'bn128' &&
    Object.keys(proof).length === 5 &&
    vector(proof.pi_a, 3) &&
    proof.pi_a[2] === '1' &&
    vector(proof.pi_c, 3) &&
    proof.pi_c[2] === '1' &&
    Array.isArray(proof.pi_b) &&
    proof.pi_b.length === 3 &&
    proof.pi_b.every((row) => vector(row, 2)) &&
    proof.pi_b[2][0] === '1' &&
    proof.pi_b[2][1] === '0'
  )
}
