import { poseidon2 } from 'poseidon-lite/poseidon2'
import { poseidon3 } from 'poseidon-lite/poseidon3'
import { poseidon4 } from 'poseidon-lite/poseidon4'
import { encodeAbiParameters, isAddress, keccak256, zeroAddress } from 'viem'
import type { Address, Hex } from 'viem'

export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
const LIMIT = 1n << 128n
const DEPTH = 16
export const VAULT_CAPACITY = 1 << DEPTH

/** Decimal wei, spending public key and random opening. Keep this encrypted. */
export type VaultNote = { amount: string; owner: string; salt: string }
export type VaultRequest = {
  chainId: number
  submitter: Address
  vault: Address
  leaves: readonly bigint[]
  input?: VaultNote
  input2?: VaultNote
  index2?: number
  secret?: bigint
  index?: number
  change?: VaultNote
  recipient?: VaultNote
  publicRecipient?: Address
  changeData: Hex
  recipientData: Hex
}
export type VaultSignals = [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]
type Pair = [bigint, bigint]
export type VaultProof = {
  signals: VaultSignals
  a: Pair
  b: [Pair, Pair]
  c: Pair
}
function validField(x: unknown): x is bigint {
  return typeof x === 'bigint' && x > 0n && x < FIELD
}

function validPositiveDecimal(x: unknown, maximum: bigint): x is string {
  return typeof x === 'string' && /^[1-9][0-9]{0,76}$/.test(x) && BigInt(x) < maximum
}

export function spendPublicKey(secret: bigint): string {
  if (!validField(secret)) throw new Error('Spend scalar is outside the field.')
  return poseidon2([5, secret]).toString()
}

export function createVaultNote(amount: bigint, owner: string): VaultNote {
  if (typeof amount !== 'bigint' || amount <= 0n || amount >= LIMIT) throw new Error('Invalid note amount.')
  if (!validPositiveDecimal(owner, FIELD)) throw new Error('Invalid spending public key.')
  const randomness = crypto.getRandomValues(new Uint8Array(31))
  const salt = randomness.reduce((sum, b) => (sum << 8n) | BigInt(b), 0n) + 1n
  return { amount: amount.toString(), owner, salt: salt.toString() }
}

export function noteCommitment(note: VaultNote): bigint {
  if (
    !validPositiveDecimal(note.amount, LIMIT) ||
    !validPositiveDecimal(note.owner, FIELD) ||
    !validPositiveDecimal(note.salt, FIELD)
  )
    throw new Error('Invalid note.')
  return poseidon4([1, note.amount, note.owner, note.salt])
}

export function noteNullifier(note: VaultNote, secret: bigint): bigint {
  if (spendPublicKey(secret) !== note.owner) throw new Error('This spend key does not own the note.')
  return poseidon3([2, secret, noteCommitment(note)])
}

export function vaultContext({
  chainId,
  submitter,
  vault,
  changeData,
  recipientData,
}: Pick<VaultRequest, 'chainId' | 'submitter' | 'vault' | 'changeData' | 'recipientData'>): bigint {
  if (!Number.isSafeInteger(chainId) || chainId < 1 || !isAddress(submitter) || submitter === zeroAddress)
    throw new Error('Invalid chain or transaction submitter.')
  if (!isAddress(vault) || vault === zeroAddress) throw new Error('Invalid vault address.')
  return (
    BigInt(
      keccak256(
        encodeAbiParameters(
          [
            { type: 'uint256' },
            { type: 'address' },
            { type: 'address' },
            { type: 'bytes' },
            { type: 'bytes' },
          ],
          [BigInt(chainId), vault, submitter, changeData, recipientData],
        ),
      ),
    ) % FIELD
  )
}

function validateLeaves(leaves: readonly bigint[]) {
  const seen = new Set<bigint>()
  if (leaves.length > VAULT_CAPACITY) throw new Error('Unexpected commitment tree contents.')
  for (const leaf of leaves) {
    if (!validField(leaf) || seen.has(leaf)) throw new Error('Unexpected commitment tree contents.')
    seen.add(leaf)
  }
}

// Build both paths in one pass, hashing only the occupied part of each level.
// Missing siblings use the all-zero subtree root for the corresponding depth.
function tree(leaves: readonly bigint[], index = 0, index2 = 0) {
  validateLeaves(leaves)
  const directions: number[] = [],
    directions2: number[] = []
  const siblings: bigint[] = [],
    siblings2: bigint[] = []
  let level = [...leaves]
  let empty = 0n
  for (let depth = 0; depth < DEPTH; depth++) {
    directions.push(index & 1)
    siblings.push(level[index ^ 1] ?? empty)
    directions2.push(index2 & 1)
    siblings2.push(level[index2 ^ 1] ?? empty)
    const next: bigint[] = []
    for (let i = 0; i < level.length; i += 2) next.push(poseidon2([level[i], level[i + 1] ?? empty]))
    level = next
    empty = poseidon2([empty, empty])
    index >>= 1
    index2 >>= 1
  }
  return { root: level[0] ?? empty, directions, siblings, directions2, siblings2 }
}

type Frontier = { prefix: bigint[]; left: bigint[]; root: bigint }
const snapshots = new WeakMap<readonly bigint[], Frontier>()

// Reuse complete subtrees to the left of the append point, never a partial
// subtree padded with zeros. The separate prefix copy detects array mutation
// as well as chain reorganizations. The cache contains only public values.
function* buildRoot(leaves: readonly bigint[], previousLeaves?: readonly bigint[]): Generator<void, bigint> {
  validateLeaves(leaves)
  const cached = snapshots.get(previousLeaves ?? leaves)
  const prior =
    cached && cached.prefix.length <= leaves.length && cached.prefix.every((v, i) => v === leaves[i])
      ? cached
      : undefined
  if (prior?.prefix.length === leaves.length) {
    snapshots.set(leaves, prior)
    return prior.root
  }
  // Freeze the input snapshot before yielding control back to the browser.
  const prefix = [...leaves]
  const left: bigint[] = []
  const start = prior?.prefix.length ?? 0
  let level = prefix.slice(start)
  let empty = 0n
  let hashes = 0
  for (let depth = 0; depth < DEPTH; depth++) {
    const offset = start >> depth
    if (prior && offset % 2 === 1) level.unshift(prior.left[depth])
    const complete = prefix.length >> depth
    if (complete & 1) left[depth] = level[complete - 1 - (offset & ~1)]
    const next: bigint[] = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(poseidon2([level[i], level[i + 1] ?? empty]))
      if (++hashes % 96 === 0) yield
    }
    level = next
    empty = poseidon2([empty, empty])
  }
  const root = level[0] ?? empty
  snapshots.set(leaves, { prefix, left, root })
  return root
}

export function treeRoot(leaves: readonly bigint[], previousLeaves?: readonly bigint[]): bigint {
  const builder = buildRoot(leaves, previousLeaves)
  let step = builder.next()
  while (!step.done) step = builder.next()
  return step.value
}

/** Yield to the UI between batches during a large cold scan. */
export async function treeRootAsync(
  leaves: readonly bigint[],
  previousLeaves?: readonly bigint[],
): Promise<bigint> {
  const builder = buildRoot(leaves, previousLeaves)
  let step = builder.next()
  while (!step.done) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    step = builder.next()
  }
  return step.value
}

function output(note: VaultNote | undefined, ciphertext: Hex) {
  if (note ? !/^0x[0-9a-fA-F]{272}$/.test(ciphertext) : ciphertext !== '0x')
    throw new Error('Each output needs exactly 136 bytes of encrypted note data.')
  if (!note) return 0n
  const commitment = noteCommitment(note)
  if (!commitment) throw new Error('A note commitment cannot be zero.')
  return commitment
}

function spendInput(
  note: VaultNote | undefined,
  index: number | undefined,
  leaves: readonly bigint[],
  secret?: bigint,
) {
  if (note === undefined && index === undefined) return 0n
  if (
    !note ||
    index === undefined ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= leaves.length ||
    leaves[index] !== noteCommitment(note)
  )
    throw new Error('Input note is missing from this tree.')
  if (secret === undefined) throw new Error('A spend requires a spending key.')
  const n = noteNullifier(note, secret)
  if (!n) throw new Error('Invalid spend nullifier.')
  return n
}

export function prepare(request: VaultRequest) {
  const { input, input2, secret, index, index2, recipient, change, publicRecipient, leaves } = request
  const changeCommitment = output(change, request.changeData)
  // Withdrawals can commit the quoted fee in place of the absent recipient note.
  const feeData =
    publicRecipient &&
    !recipient &&
    /^0x[0-9a-f]{4}$/i.test(request.recipientData) &&
    Number(request.recipientData) < 10000
  const recipientCommitment = output(recipient, feeData ? '0x' : request.recipientData)
  const binding = vaultContext(request)
  if (!binding) throw new Error('Invalid vault context.')
  if (leaves.length + Number(!!recipient) + Number(!!change) > VAULT_CAPACITY)
    throw new Error('The vault has insufficient remaining note slots.')
  if (
    (change && leaves.includes(changeCommitment)) ||
    (recipient && leaves.includes(recipientCommitment)) ||
    (change && recipient && changeCommitment === recipientCommitment)
  )
    throw new Error('Each note needs a fresh commitment.')
  if (input) {
    if (change && change.owner !== input.owner) throw new Error('Change must return to the original owner.')
    if (
      recipient
        ? publicRecipient !== undefined
        : !publicRecipient || !isAddress(publicRecipient) || publicRecipient === zeroAddress
    )
      throw new Error('Choose one private note or a public payout address.')
  } else if (
    !recipient ||
    change ||
    publicRecipient !== undefined ||
    secret !== undefined ||
    index !== undefined ||
    input2 !== undefined ||
    index2 !== undefined
  ) {
    throw new Error('A deposit needs exactly one recipient output.')
  }
  const nullifier = spendInput(input, index, leaves, secret)
  const nullifier2 = spendInput(input2, index2, leaves, secret)
  if (nullifier && nullifier === nullifier2) throw new Error('Choose two distinct input notes.')
  const balance = BigInt(input?.amount ?? recipient!.amount)
  const balance2 = BigInt(input2?.amount ?? 0)
  const amount = balance + balance2 - BigInt(change?.amount ?? 0)
  if (amount <= 0n || amount >= LIMIT || (recipient && amount !== BigInt(recipient.amount)))
    throw new Error('Input, change and payment amounts do not balance within 128 bits.')
  const { root, directions, siblings, directions2, siblings2 } = tree(leaves, index, index2)
  const destination = publicRecipient ? BigInt(publicRecipient) : 0n
  const signals: VaultSignals = [
    input ? root : 0n,
    nullifier,
    changeCommitment,
    recipientCommitment,
    recipient ? 0n : amount,
    destination,
    binding,
    input ? 0n : amount,
    nullifier2,
  ]
  return {
    signals,
    witness: {
      deposit: input ? 0 : 1,
      balance,
      balance2,
      amount,
      destination,
      binding,
      inputSalt: input?.salt ?? '0',
      inputSalt2: input2?.salt ?? '0',
      secret: secret ?? 0n,
      directions,
      siblings,
      directions2,
      siblings2,
      recipientOwner: recipient?.owner ?? '0',
      recipientSalt: recipient?.salt ?? '0',
      changeSalt: change?.salt ?? '0',
    },
  }
}
