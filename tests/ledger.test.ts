import { describe, expect, it } from 'vitest'
import { zeroAddress } from 'viem'
import {
  amount,
  ASSETS,
  DECIMALS,
  estimate,
  GAS,
  maxSpend,
  move,
  newVault,
  paymentUrl,
  readPayment,
  readReceipt,
  receiptUrl,
  tradePaper,
  units,
  type Movement,
} from '../src/ledger'
import { sampleMarket, type Trade } from '../src/markets'
import { verifyReceipt } from '../src/proof'

const origin = 'https://demo.example'
const base: Movement = { kind: 'Shield', asset: 'BNB', amount: '1', recipient: '', bnbPrice: 60 }

describe('ledger amounts and payment requests', () => {
  it('round-trips atomic units and 128-bit limits for every asset', () => {
    const limit = 1n << 128n
    for (const asset of ASSETS) {
      for (const qty of [1n, 10n ** BigInt(DECIMALS[asset]), limit - 1n]) {
        expect(units(amount(qty, asset), asset)).toBe(qty)
      }
      const tooPrecise = '0.' + '0'.repeat(DECIMALS[asset]) + '1'
      for (const invalid of [
        '',
        '0',
        '-1',
        '1e2',
        '1.2.3',
        '1 ',
        '1'.repeat(43),
        tooPrecise,
        amount(limit, asset),
      ]) {
        expect(() => units(invalid, asset)).toThrow()
      }
    }
  })

  it('round-trips fixed and open requests and rejects ambiguous or invalid links', () => {
    const recipient = newVault().profiles[1].address
    const payment = { recipient, asset: 'USDC' as const, amount: '1.000001' }
    for (const request of [payment, { ...payment, amount: '' }]) {
      const link = paymentUrl(request, origin)
      expect(link.split('#')[0]).toBe(origin + '/pay')
      expect(readPayment(link, origin)).toEqual(request)
    }
    const link = paymentUrl(payment, origin)
    for (const invalid of [
      link.replace(origin, 'https://other.example'),
      link.replace('/pay', '/verify'),
      link + '&amount=9',
      link.replace('USDC', 'OTHER'),
      link.replace(recipient, zeroAddress),
      link.replace(recipient, 'invalid'),
      link.replace('&amount=1.000001', ''),
      link + '1',
      link.replace('1.000001', '-1'),
    ])
      expect(() => readPayment(invalid, origin)).toThrow()
  })
})

describe('private and public demo movements', () => {
  it('reserves BNB gas on max shielding and charges no protocol fee', async () => {
    const vault = newVault()
    const [p] = vault.profiles
    const before = BigInt(p.notes.BNB.amount)
    const max = maxSpend(p, 'Shield', 'BNB')
    expect(max).toBe(BigInt(p.wallet.BNB) - GAS)
    expect(() => estimate(p, { ...base, amount: amount(max + 1n, 'BNB') })).toThrow(/Insufficient/)
    const shield = await move(vault, 0, { ...base, amount: amount(max, 'BNB') })
    expect(shield).toMatchObject({ kind: 'Shield', gas: true, exitFee: '0', units: String(max) })
    expect(p.wallet.BNB).toBe('0')
    expect(BigInt(p.notes.BNB.amount)).toBe(before + max)
    expect(maxSpend(p, 'Shield', 'BNB')).toBe(0n)
    const snapshot = structuredClone(vault)
    await expect(move(vault, 0, { ...base, asset: 'USDC' })).rejects.toThrow(/gas/)
    expect(vault).toEqual(snapshot)
  })

  it('delivers a proof-backed payment to the other profile and rejects a replay', async () => {
    const vault = newVault()
    const [payer, payee] = vault.profiles
    const original = payer.notes.USDC
    const balance = BigInt(payee.notes.USDC.amount)
    const gas = BigInt(payer.wallet.BNB)
    const payeeWallet = structuredClone(payee.wallet)
    const request = { recipient: payee.address, asset: 'USDC' as const, amount: '12.345678' }
    const send = { ...base, ...readPayment(paymentUrl(request, origin), origin), kind: 'Send' as const }
    const tx = await move(vault, 0, send)
    expect(payer.notes.USDC.secret).not.toBe(original.secret)
    expect(BigInt(payer.notes.USDC.amount)).toBe(BigInt(original.amount) - 12_345_678n)
    expect(BigInt(payee.notes.USDC.amount)).toBe(balance + 12_345_678n)
    expect(BigInt(payer.wallet.BNB)).toBe(gas - GAS)
    expect(payee.wallet).toEqual(payeeWallet)
    expect(tx).toMatchObject({ kind: 'Send', units: '12345678', exitFee: '0', gas: true })
    expect(payee.history[0]).toMatchObject({ kind: 'Receive', units: tx.units, receipt: tx.receipt })
    const url = receiptUrl(tx.receipt!, origin)
    expect(url.split('#')[0]).toBe(origin + '/verify')
    const receipt = readReceipt(url)
    expect(receipt).toEqual(tx.receipt)
    expect(receipt).toMatchObject({ recipient: payee.address, amount: tx.units, asset: 'USDC' })
    expect(vault.used).toEqual([receipt.nullifier])
    for (const field of [payer.address, payer.trading, original.secret, original.blinding]) {
      expect(JSON.stringify(receipt)).not.toContain(field)
    }
    expect(await verifyReceipt(receipt)).toBe(true)
    expect(await verifyReceipt({ ...receipt, amount: '12345679' })).toBe(false)
    expect(() => readReceipt(receiptUrl({ ...receipt, recipient: zeroAddress }, origin))).toThrow()
    expect(() => readReceipt('A'.repeat(4501))).toThrow()

    // Simulate reopening a stale note against the current spent-nullifier set.
    const replay = structuredClone(vault)
    replay.profiles[0].notes.USDC = original
    const before = structuredClone(replay)
    await expect(move(replay, 0, send)).rejects.toThrow(/already spent/)
    expect(replay).toEqual(before)
  }, 30_000)

  it('applies the BNB exit fee to a public payout and charges gas separately', async () => {
    const vault = newVault()
    const [payer, payee] = vault.profiles
    const before = structuredClone(vault.profiles)
    const payout = { ...base, kind: 'Withdraw' as const, recipient: payee.address, amount: '2' }
    expect(estimate(payer, { ...payout, asset: 'USDC' }).exitFee).toBe(0n)
    expect(estimate(payer, { ...payout, kind: 'Send' }).exitFee).toBe(0n)
    const tx = await move(vault, 0, payout)
    expect(tx.exitFee).toBe(String(units('0.02', 'BNB')))
    expect(BigInt(payer.notes.BNB.amount)).toBe(BigInt(before[0].notes.BNB.amount) - units('2', 'BNB'))
    expect(BigInt(payer.wallet.BNB)).toBe(BigInt(before[0].wallet.BNB) - GAS)
    expect(BigInt(payee.wallet.BNB)).toBe(BigInt(before[1].wallet.BNB) + units('1.98', 'BNB'))
    expect(payee.notes).toEqual(before[1].notes)
  }, 30_000)

  it('rejects invalid destinations, excessive spends and unsupported funding before mutation', async () => {
    const vault = newVault()
    const [p] = vault.profiles
    const before = structuredClone(vault)
    for (const change of [
      { kind: 'Send', recipient: p.address },
      { kind: 'Withdraw', recipient: zeroAddress },
      { kind: 'Send', recipient: vault.profiles[1].address, amount: '999999' },
      { kind: 'Fund', asset: 'ETH' },
      { kind: 'Return' },
      { kind: 'Return', asset: 'USDC', amount: '501' },
      { kind: 'Fund', bnbPrice: NaN },
      { kind: 'Fund', amount: '0.000000000000000001' },
    ] satisfies Partial<Movement>[]) {
      await expect(move(vault, 0, { ...base, ...change })).rejects.toThrow()
    }
    expect(vault).toEqual(before)
  })
})

describe('paper trading integration', () => {
  it('funds with net BNB, trades both sides of the book, and returns all free USDC', async () => {
    const vault = newVault()
    const p = vault.profiles[1]
    const gas = BigInt(p.wallet.BNB)
    const start = BigInt(p.notes.USDC.amount)
    expect(p.available).toBe(0)
    const fund = await move(vault, 1, { ...base, kind: 'Fund' })
    expect(fund).toMatchObject({ kind: 'Fund', recipient: p.trading, exitFee: String(units('0.01', 'BNB')) })
    expect(p.available).toBe(59.4)
    const market = sampleMarket('ASTER', '1h')
    const order: Trade = { coin: 'ASTER', side: 'long', margin: 10, leverage: 5 }
    market.asks[0].price = 50
    market.bids[0].price = 49
    const entry = tradePaper(p, market, order)
    expect(entry).toMatchObject({ kind: 'Open', builderFee: 0.0125, exchangeFee: 0.0225 })
    expect(p.available).toBe(49.365)
    const [position] = p.positions
    expect(position).toMatchObject({ entry: 50, size: 1 })
    const withdraw = { ...base, kind: 'Return' as const, asset: 'USDC' as const }
    await expect(move(vault, 1, { ...withdraw, amount: '50' })).rejects.toThrow(/Insufficient/)
    market.bids[0].price = 53
    market.asks[0].price = 54
    const exit = tradePaper(p, market, order, position.id)
    expect(exit).toMatchObject({ kind: 'Close', pnl: 3, builderFee: 0.01325, exchangeFee: 0.02385 })
    expect(p.positions).toHaveLength(0)
    expect(() => tradePaper(p, market, order, position.id)).toThrow(/closed/)
    expect(p.available).toBe(62.3279)
    const max = maxSpend(p, 'Return', 'USDC')
    const returned = await move(vault, 1, { ...withdraw, amount: amount(max, 'USDC') })
    expect(returned).toMatchObject({ kind: 'Return', gas: false, exitFee: '0' })
    expect(BigInt(p.notes.USDC.amount)).toBe(start + 62_327_900n)
    expect(p.available).toBe(0)
    expect(BigInt(p.wallet.BNB)).toBe(gas - GAS)
    expect(p.history.slice(0, 4).map((tx) => tx.kind)).toEqual(['Return', 'Close', 'Open', 'Fund'])
  }, 30_000)

  it('credits USDC without an exit fee and blocks mismatched, stale or excessive orders', async () => {
    const vault = newVault()
    const p = vault.profiles[1]
    const tx = await move(vault, 1, { ...base, asset: 'USDC', kind: 'Fund', amount: '42.000001' })
    expect(tx.exitFee).toBe('0')
    expect(p.available).toBe(42.000001)
    const before = structuredClone(p)
    const market = sampleMarket('ETH', '15m')
    const order: Trade = { coin: 'ETH', side: 'short', margin: 20, leverage: 3 }
    expect(() => tradePaper(p, { ...market, status: 'stale' }, order)).toThrow()
    expect(() =>
      tradePaper(p, { ...market, status: 'live', updatedAt: Date.now() - 31_000 }, order),
    ).toThrow()
    expect(() => tradePaper(p, market, { ...order, coin: 'BTC' })).toThrow()
    expect(() => tradePaper(p, { ...market, maxLeverage: 2 }, order)).toThrow()
    expect(() => tradePaper(p, market, { ...order, margin: 43 })).toThrow()
    expect(p).toEqual(before)
  }, 30_000)
})

it('keeps live and sample price sources separate when closing positions', () => {
  const p = newVault().profiles[0]
  const market = sampleMarket('BTC', '1h')
  const trade: Trade = { coin: 'BTC', side: 'short', margin: 50, leverage: 5 }
  tradePaper(p, market, trade)
  const id = p.positions[0].id
  expect(() => tradePaper(p, { ...market, status: 'live', updatedAt: Date.now() }, trade, id)).toThrow(
    /price source/,
  )
  expect(p.positions[0].source).toBe('sample')
  tradePaper(p, market, trade, id)
  expect(p.positions).toHaveLength(0)
})
