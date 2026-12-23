import { isAddress, zeroAddress } from 'viem'
import { parseRecipient } from './keys'
import type { Owned, Snapshot } from './scan'
import { VAULT_CAPACITY } from './model'

export type Operation = 'Shield' | 'Send' | 'Withdraw' | 'Merge'
export const amountOf = (n: Owned) => BigInt(n.note.amount)
const byValue = (a: Owned, b: Owned) =>
  amountOf(a) < amountOf(b) ? -1 : amountOf(a) > amountOf(b) ? 1 : a.index - b.index

export function spendable(s: Snapshot) {
  return s.unspent.slice(-2).reduce((n, o) => n + amountOf(o), 0n)
}
export function mergeValue(s: Snapshot) {
  if (s.unspent.length < 2) throw Error('At least two available notes are needed to combine.')
  return s.unspent
    .slice()
    .sort(byValue)
    .slice(0, 2)
    .reduce((sum, x) => sum + amountOf(x), 0n)
}

// Find an exact single note first. If only one output slot is free (or none for
// withdrawals), an exact pair still works even when a larger single note exists.
function match(notes: Owned[], n: bigint, roomForChange: boolean) {
  const first = notes.find((o) => amountOf(o) >= n)
  if (first && (amountOf(first) === n || roomForChange)) return [first]
  let a = 0,
    b = notes.length - 1,
    excess = 1n << 130n
  let chosen: Owned[] = []
  while (a < b) {
    const x = notes[a],
      y = notes[b],
      left = amountOf(x) + amountOf(y) - n
    if (left < 0n) {
      a++
      continue
    }
    if (left === 0n) return [x, y]
    if (roomForChange && left < excess) {
      chosen = [x, y]
      excess = left
    }
    b--
  }
  return chosen
}
export function plan(snapshot: Snapshot, kind: Operation, n: bigint, target: string) {
  if (n <= 0n || n >= 1n << 128n) throw Error('Invalid amount.')
  const slots = VAULT_CAPACITY - snapshot.count - (kind === 'Withdraw' ? 0 : 1)
  const noRoom = 'Vault capacity reached. Withdraw whole notes or an exact pair.'
  if (slots < 0) throw Error(noRoom)
  const notes = [...snapshot.unspent].sort(byValue)
  const inputs = kind === 'Shield' ? [] : kind === 'Merge' ? notes.slice(0, 2) : match(notes, n, slots > 0)
  if (kind === 'Merge' && mergeValue(snapshot) !== n)
    throw Error('Notes changed. Review the new combined amount.')
  if (kind !== 'Shield' && !inputs.length) {
    if (n > snapshot.total) throw Error('Insufficient private balance.')
    if (!slots) throw Error(noRoom)
    throw Error('Combine notes first. One payment can use up to two notes.')
  }
  if (inputs.length === 2 && inputs[0].index === inputs[1].index) throw Error('Choose two distinct notes.')
  const left = kind === 'Shield' ? 0n : inputs.reduce((sum, o) => sum + amountOf(o), 0n) - n
  if (left < 0n || left >= 1n << 128n) throw Error('Change is outside the allowed range.')
  if (left > 0n && !slots) throw Error(noRoom)
  if (kind === 'Send') parseRecipient(target)
  if (kind === 'Withdraw' && (!isAddress(target) || target.toLowerCase() === zeroAddress))
    throw Error('Enter a valid nonzero EVM address.')
  return { input: inputs[0] as Owned | undefined, input2: inputs[1] as Owned | undefined, left }
}
