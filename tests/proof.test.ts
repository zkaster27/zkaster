import { beforeAll, describe, expect, it } from 'vitest'
import { wtns } from 'snarkjs'
import { createNote, isReceipt, proveSpend, verifyReceipt } from '../src/proof'
import type { Spend } from '../src/proof'

describe('local Groth16 spend', () => {
  const amount = 10n ** 18n
  const input = createNote('BNB', 2n * amount)
  const recipient = '0x1111111111111111111111111111111111111111'
  let spend: Spend

  beforeAll(async () => {
    spend = await proveSpend(input, amount, recipient)
  }, 30_000)

  it('returns fresh change and a shareable receipt without note openings', async () => {
    expect(spend.change.amount).toBe(String(amount))
    expect(spend.change.secret).not.toBe(input.secret)
    const serialized = JSON.stringify(spend.receipt)
    for (const value of [input.secret, input.blinding, spend.change.secret, spend.change.blinding]) {
      expect(serialized).not.toContain(value)
    }
    expect(isReceipt(JSON.parse(serialized))).toBe(true)
    expect(await verifyReceipt(JSON.parse(serialized))).toBe(true)
  })

  it('binds the recipient, asset, amount and salt to the proof', async () => {
    for (const patch of [{ asset: 'USDC' }, { amount: '1' }, { recipient: recipient + 'a' }, { salt: '5' }]) {
      expect(await verifyReceipt({ ...spend.receipt, ...patch })).toBe(false)
    }
  })

  it('rejects altered public signals and proof points', async () => {
    for (const key of ['root', 'nullifier', 'changeCommitment', 'paymentCommitment']) {
      expect(await verifyReceipt({ ...spend.receipt, [key]: '1' })).toBe(false)
    }
    const bad = structuredClone(spend.receipt)
    bad.proof.pi_a[0] = '0'
    expect(await verifyReceipt(bad)).toBe(false)
  })

  it('rejects malformed disclosure fields and noncanonical numbers', async () => {
    for (const patch of [
      { version: 2 },
      { root: '-1' },
      { amount: '01' },
      { amount: '1'.repeat(5000) },
      { proof: null },
      { sender: 'unexpected' },
      { amount: (1n << 128n).toString() },
    ]) {
      expect(await verifyReceipt({ ...spend.receipt, ...patch })).toBe(false)
    }
    expect(await verifyReceipt(undefined)).toBe(false)
  })

  it('makes repeated spends identifiable and lets a valid change note be spent to zero', async () => {
    const repeat = await proveSpend(input, amount + 1n, recipient)
    expect(repeat.receipt.root).toBe(spend.receipt.root)
    expect(repeat.receipt.nullifier).toBe(spend.receipt.nullifier)
    const next = await proveSpend(spend.change, amount, recipient)
    expect(next.change.amount).toBe('0')
    expect(next.receipt.nullifier).not.toBe(spend.receipt.nullifier)
    expect(await verifyReceipt(next.receipt)).toBe(true)
  }, 30_000)

  it('rejects invalid balances, amounts and destinations', async () => {
    expect(() => createNote('BNB', -1n)).toThrow()
    expect(() => createNote('BNB', 1n << 128n)).toThrow()
    for (const invalid of [-1n, 0n, 2n * amount + 1n]) {
      await expect(proveSpend(input, invalid, recipient)).rejects.toThrow()
    }
    await expect(proveSpend(input, 1n, '  ')).rejects.toThrow()
  })

  it('enforces amount bounds and path bits in the circuit itself', async () => {
    const signals = {
      asset: 42,
      balance: 5,
      secret: 1,
      blinding: 2,
      siblings: [1, 2, 3, 4],
      directions: [0, 1, 0, 1],
      amount: 4,
      recipient: 12,
      salt: 13,
      changeSecret: 3,
      changeBlinding: 4,
    }
    const calculate = (patch: object) =>
      wtns.calculate({ ...signals, ...patch }, 'public/proofs/spend.wasm', { type: 'mem' })
    await expect(calculate({})).resolves.toBeUndefined()
    for (const invalid of [
      { amount: 0 },
      { amount: 6 },
      { balance: 1n << 128n },
      { directions: [0, 1, 2, 1] },
    ]) {
      await expect(calculate(invalid)).rejects.toThrow()
    }
  })
})
