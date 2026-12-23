import { formatUnits, parseUnits } from 'viem'

// Convert decimal notional to whole venue lots without rounding the size up.
const decimal = /^(0|[1-9]\d{0,14})(\.\d{1,12})?$/
export function lots(amount: string, price: string, precision?: number) {
  if (
    !decimal.test(amount) ||
    !decimal.test(price) ||
    precision === undefined ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 6
  )
    return ''
  const unit = parseUnits(price, 12)
  if (unit === 0n) return ''
  return formatUnits((parseUnits(amount, 12) * 10n ** BigInt(precision)) / unit, precision)
}
export function sizeFraction(max: string, percent: number, precision: number, mark?: string) {
  if (
    !decimal.test(max) ||
    !Number.isInteger(percent) ||
    percent < 1 ||
    percent > 100 ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 6
  )
    return ''
  const count = (parseUnits(max, 12) * BigInt(percent)) / (100n * 10n ** BigInt(12 - precision))
  if (mark === undefined) return formatUnits(count, precision)
  if (!decimal.test(mark)) return ''
  return formatUnits((count * parseUnits(mark, 12)) / 10n ** BigInt(precision + 10), 2)
}
