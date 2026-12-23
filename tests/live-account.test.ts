import { expect, it } from 'vitest'
import { parseAccount, emptyPerps } from '../src/live/account'
import { depositCall, treasury } from '../src/live/deposit-call'
import { parseEther, decodeFunctionData, parseAbi, zeroAddress } from 'viem'
const user = '0x1111111111111111111111111111111111111111'
const state = {
  availableBalance: '25.000',
  totalInitialMargin: '1',
  totalMaintMargin: '0.4',
  totalMarginBalance: '26',
  canTrade: true,
}
const position = {
  symbol: 'ASTERUSDT',
  positionSide: 'BOTH',
  positionAmt: '-100',
  marginType: 'cross',
  leverage: '5',
  entryPrice: '0.42',
  liquidationPrice: '0.9',
  unRealizedProfit: '-1.34',
}
it('preserves signed positions, margin and commission with independent list failures', () => {
  const parsed = parseAccount(user, 'ASTER', {
    state,
    active: [position],
    orders: [{}],
    fills: [
      {
        symbol: 'ASTERUSDT',
        side: 'SELL',
        qty: '1',
        price: '0.43',
        commission: '0.000012',
        commissionAsset: 'USDT',
        time: Date.now(),
      },
    ],
  })
  expect(parsed.positions[0]).toMatchObject({ side: 'Short', size: '100', coin: 'ASTER', pnl: '-1.34' })
  expect(parsed.long).toBe('25')
  expect(parsed.orders).toBeUndefined()
  expect(parsed.fills?.[0]).toMatchObject({ fee: '0.000012', feeToken: 'USDT' })
  expect(emptyPerps(parsed)).toBe(false)
})
it('rejects invalid margin and invalid owner', () => {
  expect(() =>
    parseAccount(user, 'BNB', { state: { ...state, availableBalance: 'NaN' }, active: [] }),
  ).toThrow()
  expect(() => parseAccount(zeroAddress, 'BNB', { state, active: [] })).toThrow()
})
it('pins the BSC vault, native address, trading owner, value and futures broker', () => {
  const tx = depositCall(user, '0.056')
  expect(tx.to).toBe('0x128463A60784c4D3f46c23Af3f65Ed859Ba87974')
  expect(tx.value).toBe(parseEther('0.056'))
  expect(tx.data.startsWith('0xcf4a0c5e')).toBe(true)
  const decoded = decodeFunctionData({
    abi: parseAbi(['function depositFor(address,address,uint256,uint256) payable']),
    data: tx.data,
  })
  expect(decoded.args).toEqual(['0xfdAE1bA7C826aBDc4c99903c8056f82a1A04a615', user, tx.value, 0n])
  for (const a of [zeroAddress, treasury, 'x']) expect(() => depositCall(a, '1')).toThrow()
  for (const n of ['0', '1e6', '0.0000000000000000001', '-1', '1.2.3'])
    expect(() => depositCall(user, n)).toThrow()
})
