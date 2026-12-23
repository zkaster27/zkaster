import type { Hash } from 'viem'
import { reader, verifyVault, type VaultInfo } from './release'
import { vaultAbi } from './abi'
import { noteDomain, openNote, type AccountKeys } from './keys'
import { FIELD, treeRootAsync, noteNullifier, VAULT_CAPACITY, type VaultNote } from './model'

export type Owned = { index: number; note: VaultNote; spent: boolean }
export type Snapshot = {
  count: number
  block: bigint
  hash: Hash
  leaves: readonly bigint[]
  root: bigint
  total: bigint
  notes: Owned[]
  unspent: Owned[]
}
type Cached = { deploy: Hash; state: Snapshot; spent: Set<bigint> }
const cache = new WeakMap<AccountKeys, Cached>()
const invalid = () => Error('Could not verify the vault snapshot. Refresh to retry.')
type Progress = (done: number, total: number) => void

// Read the shared sequence, never individual commitments or nullifiers that
// would identify a wallet to the RPC. A reorg discards the entire local prefix.
async function pages<T>(
  offset: number,
  end: number,
  size: number,
  read: (start: number, count: number) => Promise<T>,
  signal?: AbortSignal,
) {
  const rows: T[] = []
  for (let start = offset; start < end; start += size * 3) {
    signal?.throwIfAborted()
    rows.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(3, Math.ceil((end - start) / size)) }, (_, i) => {
          const at = start + i * size
          return read(at, Math.min(size, end - at))
        }),
      )),
    )
  }
  return rows
}

export async function scan(
  v: VaultInfo,
  keys: AccountKeys,
  progress?: Progress,
  signal?: AbortSignal,
  full = false,
): Promise<Snapshot> {
  signal?.throwIfAborted()
  const [, tip] = await Promise.all([verifyVault(v), reader.getBlock({ blockTag: 'latest' })])
  const block = tip.number
  if (!tip.hash || block < v.deployedBlock) throw invalid()
  const call = { address: v.address, abi: vaultAbi, blockNumber: block } as const
  let base = full ? undefined : cache.get(keys)
  if (base?.deploy !== v.deploy || base.state.block > block) base = undefined
  if (base?.state.hash === tip.hash) return base.state
  const [count, root, spentCount, old] = await Promise.all([
    reader.readContract({ ...call, functionName: 'nextIndex' }),
    reader.readContract({ ...call, functionName: 'root' }),
    reader.readContract({ ...call, functionName: 'nullifierCount' }),
    base ? reader.getBlock({ blockNumber: base.state.block }).catch(() => null) : null,
  ])
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > VAULT_CAPACITY ||
    !Number.isSafeInteger(spentCount) ||
    spentCount < 0 ||
    spentCount > count
  )
    throw invalid()
  if (base && (old?.hash !== base.state.hash || base.state.count > count || base.spent.size > spentCount))
    base = undefined
  const offset = base?.state.count ?? 0
  progress?.(offset, count)
  const [batch, pagesSpent] = await Promise.all([
    pages(
      offset,
      count,
      64,
      async (at, size) => {
        const result = await reader.readContract({ ...call, functionName: 'readNotes', args: [at, size] })
        if (
          result[0].length !== size ||
          result[1].length !== size ||
          result[1].some((d) => !/^0x[0-9a-fA-F]{272}$/.test(d))
        )
          throw invalid()
        return result
      },
      signal,
    ),
    pages(
      base?.spent.size ?? 0,
      spentCount,
      192,
      async (at, size) => {
        const result = await reader.readContract({
          ...call,
          functionName: 'readNullifiers',
          args: [at, size],
        })
        if (result.length !== size || result.some((n) => n <= 0n || n >= FIELD)) throw invalid()
        return result
      },
      signal,
    ),
  ])
  signal?.throwIfAborted()
  const leaves = [...(base?.state.leaves ?? []), ...batch.flatMap((row) => row[0])]
  const encrypted = batch.flatMap((row) => row[1])
  const spent = new Set([...(base?.spent ?? []), ...pagesSpent.flat()])
  if (
    leaves.length !== count ||
    encrypted.length !== count - offset ||
    spent.size !== spentCount ||
    (await treeRootAsync(leaves, base?.state.leaves)) !== root
  )
    throw invalid()
  const notes: Owned[] = []
  for (const o of base?.state.notes ?? []) {
    if (notes.length % 64 === 0) {
      signal?.throwIfAborted()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    notes.push(
      pagesSpent.length && !o.spent ? { ...o, spent: spent.has(noteNullifier(o.note, keys.secret)) } : o,
    )
  }
  const domain = noteDomain(v)
  for (let i = 0; i < encrypted.length; i++) {
    if (i % 32 === 0) {
      signal?.throwIfAborted()
      progress?.(offset + i, count)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const index = offset + i
    const note = openNote(encrypted[i], leaves[index], keys, domain)
    if (note) notes.push({ index, note, spent: spent.has(noteNullifier(note, keys.secret)) })
  }
  if ((await reader.getBlock({ blockNumber: block })).hash !== tip.hash) throw invalid()
  signal?.throwIfAborted()
  const unspent = notes
    .filter((o) => !o.spent)
    .sort((a, b) =>
      BigInt(a.note.amount) < BigInt(b.note.amount)
        ? -1
        : BigInt(a.note.amount) > BigInt(b.note.amount)
          ? 1
          : a.index - b.index,
    )
  const total = unspent.reduce((s, o) => s + BigInt(o.note.amount), 0n)
  const state = { block, hash: tip.hash, leaves, root, count, total, notes, unspent }
  cache.set(keys, { state, deploy: v.deploy, spent })
  progress?.(count, count)
  return state
}
