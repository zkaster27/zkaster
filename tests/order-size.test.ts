import { expect, it } from 'vitest'
import { lots, sizeFraction } from '../src/live/size'

it('floors the notional to the market lot size', () => {
  expect(lots('24.67', '42.18', 2)).toBe('0.58')
  expect(lots('0.10', '100000', 5)).toBe('0')
  expect(lots('60', '60', 0)).toBe('1')
  expect(lots('500', '0.00001', 2)).toBe('50000000')
  for (const bad of ['0', '', '1e2', '-1', 'Infinity']) expect(lots('12', bad, 2)).toBe('')
  expect(lots('12', '1', undefined)).toBe('')
})
it('calculates percentages from the venue size and clears an empty selection', () => {
  expect(sizeFraction('1.99', 50, 2)).toBe('0.99')
  expect(sizeFraction('1.99', 50, 2, '123.45')).toBe('122.21')
  expect(sizeFraction('1.99', 0, 2)).toBe('')
  expect(sizeFraction('1.99', 125, 2)).toBe('')
})
