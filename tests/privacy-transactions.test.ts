import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  numberToHex,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
} from 'viem'
import {
  accountKeys,
  generateKeys,
  noteDomain,
  openNote,
  parseRecipient,
  sealNote,
} from '../src/privacy/keys'
import {
  createVaultNote,
  noteCommitment,
  noteNullifier,
  prepare,
  treeRoot,
  type VaultRequest,
} from '../src/privacy/model'
import { scan } from '../src/privacy/scan'
import {
  approve,
  broadcast,
  buildPayment,
  confirmedTransaction,
  exitValue,
  findTransaction,
  grossFor,
  isPerpsUnshield,
  tokenAllowance,
  verifyReceipt,
} from '../src/privacy/transactions'
import { vaultAbi } from '../src/privacy/abi'
import type { VaultInfo } from '../src/privacy/release'
import { lookup, relayTransaction } from '../src/privacy/service'
import { prepareShield } from '../src/account/return-shield'

const stub = vi.hoisted(() => ({
  readContract: vi.fn(),
  getBlock: vi.fn(),
  getLogs: vi.fn(),
  getTransactionReceipt: vi.fn(),
  getTransaction: vi.fn(),
  getBalance: vi.fn(),
  estimateGas: vi.fn(),
  getGasPrice: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  verifyVault: vi.fn(),
  prove: vi.fn(),
}))
vi.mock('../src/privacy/release', () => ({
  network: { id: 56 },
  reader: stub,
  verifyVault: stub.verifyVault,
}))
vi.mock('../src/privacy/proof', () => ({ prove: stub.prove }))
const address = (n: number): Address => getAddress(numberToHex(n, { size: 20 }))
const hash = (n: number): Hash => numberToHex(n, { size: 32 })
const v: VaultInfo = {
  chainId: 56,
  address: address(333),
  deploy: hash(555),
  verifier: address(999),
  exitBps: 33,
  deployedBlock: 1n,
  asset: { symbol: 'BNB', decimals: 18 },
}
const relay = address(101)
const owner = address(121)
const transactionHash = hash(33333)
const localFetch = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', localFetch)
  stub.verifyVault.mockResolvedValue(undefined)
  stub.getBalance.mockResolvedValue(100000000000000000000n)
  stub.getGasPrice.mockResolvedValue(3n)
  stub.estimateGas.mockResolvedValue(100000n)
  stub.waitForTransactionReceipt.mockResolvedValue({ transactionHash, status: 'success' })
  // Only public signals are used by these offline transport tests. No genuine
  // proof, wallet signature or RPC transaction leaves the test process.
  stub.prove.mockImplementation((request: VaultRequest) => ({
    signals: prepare(request).signals,
    a: [1n, 2n],
    b: [
      [3n, 4n],
      [5n, 6n],
    ],
    c: [7n, 8n],
  }))
})
afterEach(() => vi.unstubAllGlobals())

function setup() {
  const seed = generateKeys()
  const keys = accountKeys(seed, v)
  const other = accountKeys(generateKeys(), v)
  const domain = noteDomain(v)
  const al = parseRecipient(keys.recipient).owner,
    bo = parseRecipient(other.recipient).owner
  const notes = [createVaultNote(70n, al), createVaultNote(60n, bo), createVaultNote(40n, al)]
  const tree = {
    leaves: notes.map(noteCommitment),
    ciphertexts: notes.map((n) => sealNote(n, n.owner === al ? keys.recipient : other.recipient, domain)),
    spent: [] as bigint[],
  }
  const block = { number: 8n, hash: hash(8) }
  stub.getBlock.mockImplementation(async ({ blockNumber }: { blockNumber?: bigint }) =>
    blockNumber === undefined ? { ...block } : { number: blockNumber, hash: hash(Number(blockNumber)) },
  )
  stub.readContract.mockImplementation(
    ({ functionName, blockNumber, args }: { functionName: string; blockNumber: bigint; args: number[] }) => {
      expect(blockNumber).toBe(block.number)
      switch (functionName) {
        case 'nextIndex':
          return tree.leaves.length
        case 'nullifierCount':
          return tree.spent.length
        case 'root':
          return treeRoot(tree.leaves.slice())
        case 'readNotes':
          return [
            tree.leaves.slice(args[0], args[0] + args[1]),
            tree.ciphertexts.slice(args[0], args[0] + args[1]),
          ]
        case 'readNullifiers':
          return tree.spent.slice(args[0], args[0] + args[1])
        default:
          throw Error('Individual note queries are not allowed.')
      }
    },
  )
  const wallet = vi.fn(async ({ method }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_accounts') return [owner]
    if (method === 'eth_chainId') return numberToHex(56)
    if (method === 'eth_sendTransaction') return transactionHash
    throw Error('Unexpected wallet request')
  })
  const payer = { address: owner, provider: { request: wallet } as unknown as EIP1193Provider }
  return { keys, other, seed, notes, tree, block, wallet, payer }
}
function decode(data: Hex) {
  const call = decodeFunctionData({ abi: vaultAbi, data })
  if (call.functionName !== 'transact') throw Error()
  return call.args
}

describe('recovery, note delivery and spend exclusion', () => {
  it('rebuilds across devices and updates only the unspent balance after a confirmed spend', async () => {
    const f = setup()
    const s = await scan(v, f.keys)
    expect(s.total).toBe(110n)
    expect(s.unspent.map((n) => n.index)).toEqual([2, 0])
    expect((await scan(v, f.other)).total).toBe(60n)
    const built = await buildPayment(v, s, f.keys, 'Send', 100n, f.other.recipient, relay)
    const [, , , signals, change, recipient] = decode(built.data)
    f.tree.leaves.push(signals[2], signals[3])
    f.tree.ciphertexts.push(change, recipient)
    f.tree.spent.push(signals[1], signals[8])
    f.block.number = 9n
    f.block.hash = hash(9)
    expect((await scan(v, f.keys)).total).toBe(10n)
    expect((await scan(v, accountKeys(f.seed, v))).total).toBe(10n)
    expect((await scan(v, f.other)).total).toBe(160n)
    expect(stub.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: 'readNotes', args: [3, 2] }),
    )
    await expect(
      buildPayment(v, await scan(v, f.keys), f.keys, 'Send', 100n, f.other.recipient, relay),
    ).rejects.toThrow(/Insufficient/)
    expect(localFetch).not.toHaveBeenCalled()
  })
  it('rejects unverifiable pages, duplicate nullifiers, reorgs mid-read, and incorrect roots', async () => {
    const f = setup()
    const spent = noteNullifier(f.notes[0], f.keys.secret)
    f.tree.spent = [spent, spent]
    await expect(scan(v, f.keys)).rejects.toThrow()
    f.tree.spent = []
    f.block.hash = hash(101)
    await expect(scan(v, f.keys)).rejects.toThrow()
    f.block.hash = hash(8)
    f.tree.ciphertexts[0] = '0x1234'
    await expect(scan(v, f.keys)).rejects.toThrow()
    const good = setup()
    stub.readContract.mockReturnValueOnce(3).mockReturnValueOnce(1n)
    await expect(scan(v, good.keys)).rejects.toThrow()
  })
  it('fails closed for an unverified deployment or cancelled scan', async () => {
    const f = setup()
    stub.verifyVault.mockRejectedValueOnce(Error('unverified'))
    await expect(scan(v, f.keys)).rejects.toThrow(/unverified/)
    const control = new AbortController()
    control.abort()
    await expect(scan(v, f.keys, undefined, control.signal)).rejects.toThrow()
    expect(stub.readContract).not.toHaveBeenCalled()
  })
  it('labels perps unshields using saved intent or the original relayed trading-wallet payout', async () => {
    const f = setup()
    const { data } = await buildPayment(v, await scan(v, f.keys), f.keys, 'Withdraw', 11n, owner, relay)
    const entry = { kind: 'Withdraw' as const, amount: '11', data, time: 1, relayed: true }
    expect(isPerpsUnshield(entry, owner)).toBe(true)
    expect(isPerpsUnshield(entry, address(888))).toBe(false)
    expect(isPerpsUnshield({ ...entry, relayed: false }, owner)).toBe(false)
    expect(isPerpsUnshield({ ...entry, forPerps: false }, owner)).toBe(false)
    expect(isPerpsUnshield({ ...entry, data: '0xab' }, owner)).toBe(false)
    expect(isPerpsUnshield({ ...entry, fundingId: 'legacy' }, address(888))).toBe(true)
    expect(isPerpsUnshield({ ...entry, forPerps: true }, owner)).toBe(true)
    expect(isPerpsUnshield({ ...entry, kind: 'Shield', forPerps: true }, owner)).toBe(false)
    expect(localFetch).not.toHaveBeenCalled()
  })
  it('checks the generated public signals against the local review and never forwards a modified proof', async () => {
    const f = setup()
    const s = await scan(v, f.keys)
    stub.prove.mockImplementationOnce((r: VaultRequest) => {
      const { signals } = prepare(r)
      signals[5] = BigInt(address(944))
      return { signals }
    })
    await expect(buildPayment(v, s, f.keys, 'Withdraw', 11n, owner, relay)).rejects.toThrow(/proof/)
    expect(localFetch).not.toHaveBeenCalled()
  })
})
describe('asset, payer and relay enforcement', () => {
  it('prices the exact returned BNB deposit and rejects gas above the reviewed reserve', async () => {
    const { seed, payer, wallet } = setup()
    const signal = new AbortController().signal
    const balance = 350000000000000000n
    stub.getBalance.mockResolvedValue(balance)
    stub.estimateGas.mockResolvedValue(2318277n)
    const { ready, reserve } = await prepareShield({ owner, seed, signal, raw: '' }, v, signal)
    const cost = 2897847n * 3n
    expect(reserve).toBe(cost + (cost + 7n) / 8n)
    expect(ready.value + reserve).toBe(balance)
    expect(stub.estimateGas).toHaveBeenLastCalledWith({
      account: owner,
      to: v.address,
      value: ready.value,
      data: ready.data,
    })
    stub.getGasPrice.mockResolvedValue(6n)
    const before = vi.fn()
    await expect(broadcast(v, ready, { ...payer, maxGasCost: reserve }, undefined, before)).rejects.toThrow(
      /Gas increased/,
    )
    expect(before).not.toHaveBeenCalled()
    expect(wallet).not.toHaveBeenCalled()
  })
  it('stops when the wallet cannot cover shielding gas', async () => {
    const { seed, wallet } = setup()
    const signal = new AbortController().signal
    stub.getBalance.mockResolvedValue(375000n)
    await expect(prepareShield({ owner, seed, signal, raw: '' }, v, signal)).rejects.toThrow(/Insufficient/)
    expect(wallet).not.toHaveBeenCalled()
  })
  it('shields only to the selected wallet and sends the exact amount after final authorization', async () => {
    const f = setup()
    const s = await scan(v, f.keys)
    const built = await buildPayment(v, s, f.keys, 'Shield', 25n, '', owner)
    expect(built.value).toBe(25n)
    const [, , , signals, , encrypted] = decode(built.data)
    expect(signals[7]).toBe(25n)
    expect(openNote(encrypted, signals[3], f.keys, noteDomain(v))?.amount).toBe('25')
    expect(f.wallet).not.toHaveBeenCalled()
    await expect(broadcast(v, built, undefined, owner, async () => {})).rejects.toThrow()
    await expect(broadcast(v, { ...built, value: 26n }, f.payer, undefined, async () => {})).rejects.toThrow()
    expect(localFetch).not.toHaveBeenCalled()
    const before = vi.fn(async () => {
      expect(f.wallet.mock.calls.some(([x]) => x.method === 'eth_sendTransaction')).toBe(false)
    })
    expect(await broadcast(v, built, f.payer, undefined, before)).toBe(transactionHash)
    expect(before).toHaveBeenCalledOnce()
    expect(f.wallet).toHaveBeenCalledWith({
      method: 'eth_sendTransaction',
      params: [expect.objectContaining({ from: owner, to: v.address, value: '0x19', data: built.data })],
    })
  })
  it('allows only an exact token approval or a reset, with a separate deposit action', async () => {
    const f = setup()
    const token = { ...v, asset: { address: address(88), decimals: 6, symbol: 'COIN' } }
    let allowance = 10n
    stub.readContract.mockImplementation(({ functionName }) =>
      functionName === 'balanceOf' ? 100n : allowance,
    )
    expect(await tokenAllowance(token, f.payer, 15n)).toBe(0n)
    allowance = 0n
    expect(await tokenAllowance(token, f.payer, 15n)).toBe(15n)
    await expect(approve(token, f.payer, 15n, 16n)).rejects.toThrow()
    expect(f.wallet).not.toHaveBeenCalled()
    stub.waitForTransactionReceipt.mockImplementationOnce(async () => {
      allowance = 15n
      return { transactionHash, status: 'success' }
    })
    await approve(token, f.payer, 15n, 15n)
    expect(await tokenAllowance(token, f.payer, 15n)).toBeUndefined()
    expect(f.wallet.mock.calls.filter(([x]) => x.method === 'eth_sendTransaction')).toHaveLength(1)
  })
  it('sends only approved calldata to the relay, never the witness or disclosure, without retries', async () => {
    const f = setup()
    const built = await buildPayment(v, await scan(v, f.keys), f.keys, 'Send', 10n, f.other.recipient, relay)
    await expect(broadcast(v, built, f.payer, relay, async () => {})).rejects.toThrow()
    await expect(
      broadcast(v, built, undefined, relay, async () => {
        throw Error('reservation failed')
      }),
    ).rejects.toThrow(/reservation/)
    expect(localFetch).not.toHaveBeenCalled()
    localFetch.mockRejectedValueOnce(Error('timeout'))
    await expect(broadcast(v, built, undefined, relay, async () => {})).rejects.toThrow(/timeout/)
    expect(localFetch).toHaveBeenCalledOnce()
    expect(f.wallet).not.toHaveBeenCalled()
    expect(localFetch.mock.calls[0][0]).toBe('/api/stealth/privacy/relay')
    expect(JSON.parse(localFetch.mock.calls[0][1].body)).toEqual({ vault: v.address, data: built.data })
    expect(localFetch.mock.calls[0][1]).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
  })
  it('requests the original relay hash without resubmitting the action or revealing a note opening', async () => {
    const f = setup()
    const built = await buildPayment(v, await scan(v, f.keys), f.keys, 'Send', 10n, f.other.recipient, relay)
    localFetch
      .mockResolvedValueOnce(Response.json({ hash: null }))
      .mockResolvedValueOnce(Response.json({ hash: transactionHash }))
    await expect(relayTransaction(v, built.data)).rejects.toThrow(/No relay/)
    expect(await relayTransaction(v, built.data)).toBe(transactionHash)
    expect(localFetch).toHaveBeenCalledTimes(2)
    for (const [url, options] of localFetch.mock.calls) {
      expect(url).toBe('/api/stealth/privacy/receipt')
      expect(JSON.parse(options.body)).toEqual({ vault: v.address, data: built.data })
    }
    expect(f.wallet).not.toHaveBeenCalled()
  })
  it('prevents malformed directory records from silently redirecting a send', async () => {
    vi.stubGlobal('location', { origin: 'https://stealth.invalid' })
    localFetch.mockResolvedValue(Response.json({ listing: { recipient: 'invalid', address: owner } }))
    await expect(lookup(v, owner)).rejects.toThrow()
    await expect(lookup(v, zeroAddress)).rejects.toThrow()
    expect(localFetch).toHaveBeenCalledOnce()
    expect(JSON.parse(localFetch.mock.calls[0][1].body)).toEqual({ deploy: v.deploy, address: owner })
  })
  it('grosses up exact payout amounts without floating-point rounding', () => {
    for (const bps of [0, 1, 33, 97, 500, 9999]) {
      const vault = { ...v, exitBps: bps }
      for (const amount of [1n, 99n, 103n, 302n, 9999n, 10000n, 999999999999999999999n]) {
        const gross = grossFor(vault, amount)
        expect(exitValue(vault, gross).net).toBe(amount)
        if (gross > 1n) expect(exitValue(vault, gross - 1n).net).toBeLessThan(amount)
      }
    }
    expect(() => grossFor({ ...v, exitBps: 10000 }, 10n)).toThrow()
    expect(() => grossFor({ ...v, asset: { ...v.asset, address: address(1) } }, 10n)).toThrow()
  })
})

function observe(data: Hex) {
  const [, , , s, change, recipient] = decode(data)
  const tx = {
    hash: transactionHash,
    from: relay,
    to: v.address,
    input: data,
    value: 0n,
    blockNumber: 7n,
    blockHash: hash(7),
  }
  const nullifiers = [s[1], s[8]].filter(Boolean).map((nullifier) => ({
    address: v.address,
    topics: encodeEventTopics({ abi: vaultAbi, eventName: 'NullifierSpent', args: { nullifier } }),
    data: '0x',
  }))
  const outputs = [
    { c: s[2], d: change },
    { c: s[3], d: recipient },
  ]
    .filter((x) => x.c)
    .map(({ c, d }, i) => ({
      address: v.address,
      topics: encodeEventTopics({
        abi: vaultAbi,
        eventName: 'NoteAdded',
        args: { index: i + 3, commitment: c },
      }),
      data: encodeAbiParameters([{ type: 'bytes' }], [d]),
    }))
  const logs = [...nullifiers, ...outputs]
  const receipt = { transactionHash, blockNumber: 7n, blockHash: hash(7), status: 'success', logs }
  stub.getTransaction.mockResolvedValue(tx)
  stub.getTransactionReceipt.mockResolvedValue(receipt)
  return { tx, receipt }
}
describe('confirmed receipts without wallet access', () => {
  it('finds a lost acknowledgement without a new send or disclosure of an individual nullifier to the RPC', async () => {
    const f = setup()
    const built = await buildPayment(v, await scan(v, f.keys), f.keys, 'Send', 100n, f.other.recipient, relay)
    const { tx } = observe(built.data)
    const [, , , s] = decode(built.data)
    stub.getLogs.mockResolvedValue([{ args: { nullifier: s[1] }, transactionHash }])
    expect(await findTransaction(v, built.data, 4n)).toBe(transactionHash)
    expect(stub.getLogs.mock.calls[0][0]).not.toHaveProperty('args')
    tx.input = '0x00'
    await expect(findTransaction(v, built.data, 4n)).rejects.toThrow()
    expect(f.wallet).not.toHaveBeenCalled()
    expect(localFetch).not.toHaveBeenCalled()
  })
  it('checks recipient, amount, submitter, nullifiers, ciphertexts, tx and canonical block', async () => {
    const f = setup()
    const built = await buildPayment(v, await scan(v, f.keys), f.keys, 'Send', 100n, f.other.recipient, relay)
    const { receipt, tx } = observe(built.data)
    const d = { ...built.disclosure!, tx: transactionHash }
    expect((await verifyReceipt(v, d)).block).toBe(7n)
    expect(f.wallet).not.toHaveBeenCalled()
    await expect(verifyReceipt(v, { ...d, amount: '99' })).rejects.toThrow()
    await expect(verifyReceipt(v, { ...d, recipient: f.keys.recipient })).rejects.toThrow()
    await expect(confirmedTransaction(v, transactionHash, '0x01')).rejects.toThrow()
    tx.from = owner
    await expect(verifyReceipt(v, d)).rejects.toThrow()
    tx.from = relay
    f.block.number = 7n
    await expect(verifyReceipt(v, d)).rejects.toThrow()
    f.block.number = 8n
    receipt.logs.pop()
    await expect(verifyReceipt(v, d)).rejects.toThrow()
    receipt.status = 'reverted'
    await expect(verifyReceipt(v, d)).rejects.toThrow()
  })
  it('requires the withdrawal and exit payment events for the exact net amount', async () => {
    const f = setup()
    const vault = { ...v, exitBps: 500 }
    const built = await buildPayment(vault, await scan(vault, f.keys), f.keys, 'Withdraw', 100n, owner, relay)
    const { receipt } = observe(built.data)
    await expect(confirmedTransaction(vault, transactionHash)).rejects.toThrow()
    const logs: unknown[] = receipt.logs
    logs.push({
      address: vault.address,
      topics: encodeEventTopics({ abi: vaultAbi, eventName: 'Withdrawn', args: { to: owner } }),
      data: hash(100),
    })
    const paid = {
      address: vault.address,
      topics: encodeEventTopics({ abi: vaultAbi, eventName: 'ExitPaid' }),
      data: encodeAbiParameters(
        [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
        [100n, 5n, 95n],
      ),
    }
    logs.push(paid)
    expect((await confirmedTransaction(vault, transactionHash)).block).toBe(7n)
    paid.data = encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
      [100n, 4n, 96n],
    )
    await expect(confirmedTransaction(vault, transactionHash)).rejects.toThrow()
  })
})
