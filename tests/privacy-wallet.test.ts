import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bytesToHex,
  encodeAbiParameters,
  keccak256,
  stringToHex,
  numberToHex,
  type Address,
  type Hash,
} from 'viem'
import {
  accountKeys,
  generateKeys,
  noteDomain,
  openNote,
  parseRecipient,
  sealNote,
} from '../src/privacy/keys'
import { createBackup, readEnvelope, unlockBackup, rewrapBackup } from '../src/privacy/backup'
import {
  FIELD,
  createVaultNote,
  noteCommitment,
  noteNullifier,
  prepare,
  treeRoot,
  treeRootAsync,
  VAULT_CAPACITY,
  vaultContext,
} from '../src/privacy/model'
import {
  disclosure,
  paymentLink,
  paymentNote,
  privateAddress,
  quantity,
  readPayment,
  readReceipt,
  readRoute,
  receiptLink,
} from '../src/privacy/links'
import { readHistory, writeHistory, type Entry } from '../src/privacy/journal'
import { plan, mergeValue, spendable } from '../src/privacy/planning'
import type { Snapshot } from '../src/privacy/scan'
import type { VaultInfo } from '../src/privacy/release'

const address = (n: number): Address => numberToHex(n, { size: 20 })
const hash = (n: number): Hash => numberToHex(n, { size: 32 })
const vault: VaultInfo = {
  chainId: 56,
  address: address(123),
  deploy: hash(456),
  verifier: address(789),
  exitBps: 37,
  deployedBlock: 1n,
  asset: { symbol: 'BNB', decimals: 18 },
}
const origin = 'https://stealth.invalid'
const seed = generateKeys()
const alice = accountKeys(seed, vault)
const bob = accountKeys(generateKeys(), vault)
const domain = noteDomain(vault)
const owner = parseRecipient(alice.recipient).owner
const note = (n: bigint) => createVaultNote(n, owner)
afterEach(() => vi.unstubAllGlobals())

describe('private wallet recovery and delivery', () => {
  it('keeps the same wallet when changing a backup passphrase', async () => {
    const first = crypto.randomUUID()
    const next = crypto.randomUUID()
    const before = await createBackup(first)
    const original = await unlockBackup(before, first)
    const recipient = accountKeys(original, vault).recipient
    const after = await rewrapBackup(original, next)
    const restored = await unlockBackup(after, next)
    expect(accountKeys(restored, vault).recipient === recipient).toBe(true)
    expect(accountKeys(original, vault).recipient === recipient).toBe(true)
    await expect(unlockBackup(after, first)).rejects.toThrow(/passphrase/)
    await expect(rewrapBackup(new Uint8Array(64), next)).rejects.toThrow()
    original.fill(0)
    restored.fill(0)
  })
  it('round-trips an authenticated backup and rejects tampering, incorrect passwords and previous formats', async () => {
    const pass = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
    const raw = await createBackup(pass)
    const a = await unlockBackup(raw, pass)
    const b = await unlockBackup(raw, pass)
    expect(a).toHaveLength(64)
    expect(accountKeys(a, vault).recipient === accountKeys(b, vault).recipient).toBe(true)
    expect(raw.includes(bytesToHex(a).slice(2)) || raw.includes(pass)).toBe(false)
    await expect(unlockBackup(raw, pass + 'x')).rejects.toThrow(/passphrase/)
    const e = readEnvelope(raw)
    await expect(
      unlockBackup(JSON.stringify({ ...e, salt: numberToHex(42, { size: 16 }) }), pass),
    ).rejects.toThrow()
    expect(() => readEnvelope(JSON.stringify({ ...e, version: 1 }))).toThrow()
    expect(() => readEnvelope(JSON.stringify({ ...e, extra: 'injection' }))).toThrow()
    expect(() => readEnvelope('x'.repeat(9999))).toThrow()
    await expect(createBackup('short')).rejects.toThrow()
    a.fill(0)
    b.fill(0)
  })
  it('separates spending and viewing material and never reuses addresses between deployments', () => {
    const a = seed.slice()
    a[0] ^= 1
    const b = seed.slice()
    b[32] ^= 1
    expect(accountKeys(a, vault).secret === alice.secret).toBe(false)
    expect(bytesToHex(accountKeys(a, vault).view) === bytesToHex(alice.view)).toBe(true)
    expect(accountKeys(b, vault).secret === alice.secret).toBe(true)
    expect(bytesToHex(accountKeys(b, vault).view) === bytesToHex(alice.view)).toBe(false)
    expect(accountKeys(seed, { ...vault, deploy: hash(33) }).recipient).not.toBe(alice.recipient)
    expect(accountKeys(seed, { ...vault, chainId: 1 }).recipient).not.toBe(alice.recipient)
  })
  it('recognizes only authenticated outputs for the correct deployment, commitment and viewing key', () => {
    const n = note(70n),
      c = noteCommitment(n)
    const encrypted = sealNote(n, alice.recipient, domain)
    expect(encrypted).toHaveLength(274)
    expect(sealNote(n, alice.recipient, domain)).not.toBe(encrypted)
    expect(openNote(encrypted, c, { view: alice.view, recipient: alice.recipient }, domain)).toEqual(n)
    expect(openNote(encrypted, c, bob, domain)).toBeNull()
    expect(openNote(encrypted, c, alice, domain + 'x')).toBeNull()
    expect(openNote(encrypted, c + 1n, alice, domain)).toBeNull()
    const tampered = encrypted.slice(0, -1) + (encrypted.endsWith('1') ? '0' : '1')
    expect(openNote(tampered as Hash, c, alice, domain)).toBeNull()
    expect(() => noteNullifier(n, bob.secret)).toThrow()
    expect(() => sealNote(n, bob.recipient, domain)).toThrow()
  })
  it('rejects malformed addresses, low-order viewing keys and addresses from earlier wallets', () => {
    expect(() => parseRecipient('st2_' + alice.recipient.slice(4))).toThrow()
    expect(() => parseRecipient('st3_' + 'f'.repeat(136))).toThrow()
    const body = ('0x' + alice.recipient.slice(4, 68) + '0'.repeat(64)) as Hash
    expect(() => parseRecipient('st3_' + body.slice(2) + keccak256(body).slice(2, 10))).toThrow(/viewing key/)
  })
  it('persists only authenticated, encrypted local history and isolates it per wallet', () => {
    let persisted = ''
    vi.stubGlobal('localStorage', {
      getItem: () => persisted,
      setItem: (_id: string, value: string) => {
        persisted = value
      },
    })
    const record: Entry = {
      kind: 'Send',
      amount: '9300',
      time: 100,
      data: '0x0011',
      hash: hash(654321),
      disclosure: disclosure(bob.recipient, 9300n),
    }
    expect(writeHistory(vault, alice, [record])).toBe(true)
    expect(persisted).not.toContain(record.hash)
    expect(persisted).not.toContain(bob.recipient)
    expect(readHistory(vault, alice)).toEqual([record])
    expect(readHistory(vault, bob)).toEqual([])
    persisted = persisted.slice(0, -2)
    expect(readHistory(vault, alice)).toEqual([])
  })
})

describe('versioned payment and disclosure links', () => {
  it('binds a request to origin, network, deployment, address, amount and expiry', () => {
    const amount = '0.012345678901234567'
    const until = Date.now() + 900000
    const link = paymentLink(vault, alice.recipient, amount, until, origin)
    expect(new URL(link).search).toBe('')
    expect(readPayment(vault, link, origin)).toEqual({ to: alice.recipient, amount, until })
    expect(readRoute(new URL(link).hash, [vault], origin)).toMatchObject({ kind: 'pay', amount, link })
    expect(readPayment(vault, privateAddress(vault, alice.recipient), origin).to).toBe(alice.recipient)
    for (const bad of [
      link + '&amount=2',
      link + '&pay=fake',
      link + '&from=alice',
      link.replace('/private', '/pay'),
      link.replace(origin, origin + '.invalid'),
      link.replace('blindside3', 'blindside'),
      link.replace('blindside3', 'stealth3'),
      link.replace(String(until), '1000000000000'),
    ]) {
      expect(() => readPayment(vault, bad, origin)).toThrow()
    }
    expect(() => readPayment({ ...vault, deploy: hash(7) }, link, origin)).toThrow()
    expect(() => readRoute('#vault=test&to=abc', [vault], origin)).toThrow()
    expect(() => readRoute('#fund=abc&to=0x004', [vault], origin)).toThrow()
  })
  it('accepts original addresses, links and receipts without accepting a swapped prefix', () => {
    const body = ['stealth3', vault.chainId, vault.deploy, alice.recipient].join('.')
    const old = body + '.' + keccak256(stringToHex(body)).slice(2, 18)
    const current = privateAddress(vault, alice.recipient)
    expect(current.startsWith('blindside3.')).toBe(true)
    expect(readPayment(vault, old, origin).to).toBe(alice.recipient)
    const hash = '#pay=' + old + '&amount=0.6'
    expect(readRoute(hash, [vault], origin)).toMatchObject({
      kind: 'pay',
      amount: '0.6',
      to: alice.recipient,
    })
    const receipt = { ...disclosure(alice.recipient, 1n), tx: numberToHex(10, { size: 32 }) }
    const fragment = new URL(receiptLink(vault, receipt, origin)).hash
    expect(fragment).toContain(current)
    expect(readReceipt(vault, fragment.replace(current, old))).toEqual(receipt)
    expect(() => readPayment(vault, old.replace('stealth3.', 'blindside3.'), origin)).toThrow()
    expect(() => readPayment({ ...vault, chainId: 1 }, old, origin)).toThrow()
  })
  it('preserves exact base units and refuses rounding or ambiguous input', () => {
    expect(quantity(vault, '0.000000000000000001')).toBe(1n)
    for (const n of ['NaN', '.1', '1.0000000000000000001', '1e2', '1.', '-1', '0', ' 2', '01', '1,000'])
      expect(() => quantity(vault, n)).toThrow()
    expect(() => quantity({ ...vault, asset: { decimals: 0, symbol: 'TOK' } }, '1.1')).toThrow()
  })
  it('shares only one note opening, with both public recipient keys committed', () => {
    const d = { ...disclosure(bob.recipient, 42n), tx: hash(999) }
    const link = receiptLink(vault, d, origin)
    const fragment = new URL(link).hash
    expect(readReceipt(vault, fragment)).toEqual(d)
    expect(readRoute(fragment, [vault], origin)).toMatchObject({ kind: 'receipt', receipt: d })
    expect(link).not.toContain(alice.recipient)
    const c = noteCommitment(paymentNote(vault, d))
    const body = ('0x' + bob.recipient.slice(4, 68) + alice.recipient.slice(68, 132)) as Hash
    const changed = 'st3_' + body.slice(2) + keccak256(body).slice(2, 10)
    expect(noteCommitment(paymentNote(vault, { ...d, recipient: changed }))).not.toBe(c)
    expect(noteCommitment(paymentNote(vault, { ...d, amount: '41' }))).not.toBe(c)
    expect(() => readReceipt(vault, fragment + '&tx=duplicated')).toThrow()
    expect(() => readReceipt(vault, fragment.replace('amount=42', 'amount=0'))).toThrow()
    expect(() => readReceipt(vault, '#receipt=' + d.tx)).toThrow()
  })
})

function snapshot(values: bigint[]): Snapshot {
  const notes = values.map((n, index) => ({ index, note: note(n), spent: false }))
  const leaves = notes.map((n) => noteCommitment(n.note))
  return {
    notes,
    unspent: notes,
    leaves,
    root: treeRoot(leaves),
    total: values.reduce((sum, n) => sum + n, 0n),
    block: 9n,
    hash: hash(99),
    count: values.length,
  }
}
describe('two-input private accounting', () => {
  it('uses valid pairs at full capacity and requires a slot for change', () => {
    const s = snapshot([4n, 7n, 15n])
    expect(spendable(s)).toBe(22n)
    expect(mergeValue(s)).toBe(11n)
    expect(plan(s, 'Merge', 11n, '').left).toBe(0n)
    expect(() => plan(s, 'Send', 23n, bob.recipient)).toThrow(/Combine/)
    expect(() => plan(s, 'Withdraw', 28n, address(3))).toThrow(/Insufficient/)
    s.count = VAULT_CAPACITY
    const p = plan(s, 'Withdraw', 11n, address(12))
    expect(p.input2?.index).toBe(1)
    expect(p.left).toBe(0n)
    expect(() => plan(s, 'Withdraw', 10n, address(12))).toThrow(/capacity/)
    expect(() => plan(s, 'Send', 7n, bob.recipient)).toThrow(/capacity/)
    expect(() => plan(s, 'Shield', 7n, '')).toThrow(/capacity/)
  })
  it('binds proof inputs to the exact submitter, vault and encrypted outputs', async () => {
    const s = snapshot([40n, 70n])
    const recipient = paymentNote(vault, disclosure(bob.recipient, 100n))
    const change = note(10n)
    const request = {
      chainId: vault.chainId,
      vault: vault.address,
      submitter: address(110),
      leaves: s.leaves,
      secret: alice.secret,
      input: s.notes[0].note,
      index: 0,
      input2: s.notes[1].note,
      index2: 1,
      recipient,
      change,
      recipientData: sealNote(recipient, bob.recipient, domain),
      changeData: sealNote(change, alice.recipient, domain),
    }
    const context =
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
            [
              BigInt(vault.chainId),
              vault.address,
              request.submitter,
              request.changeData,
              request.recipientData,
            ],
          ),
        ),
      ) % FIELD
    expect(prepare(request).signals).toEqual([
      s.root,
      noteNullifier(request.input, alice.secret),
      noteCommitment(change),
      noteCommitment(recipient),
      0n,
      0n,
      context,
      0n,
      noteNullifier(request.input2, alice.secret),
    ])
    expect(vaultContext({ ...request, submitter: address(111) })).not.toBe(context)
    expect(vaultContext({ ...request, vault: address(222) })).not.toBe(context)
    expect(vaultContext({ ...request, recipientData: '0x' })).not.toBe(context)
    expect(() => prepare({ ...request, input2: request.input, index2: 0 })).toThrow(/distinct/)
    expect(() => prepare({ ...request, secret: bob.secret })).toThrow()
    expect(() => prepare({ ...request, change: note(11n) })).toThrow()
    expect(() => prepare({ ...request, recipientData: '0x12' })).toThrow()
    const next = [...s.leaves, noteCommitment(change), noteCommitment(recipient)]
    expect(await treeRootAsync(next, s.leaves)).toBe(treeRoot(next.slice()))
    expect(() => treeRoot([1n, 1n])).toThrow()
  })
})
