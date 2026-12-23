import { encodeFunctionData, getAddress, parseAbi, parseEther, zeroAddress } from 'viem'
// https://github.com/asterdex/api-docs/blob/master/demo/aster-deposit-withdrawal.md#depositfor
export const treasury = getAddress('0x128463A60784c4D3f46c23Af3f65Ed859Ba87974')
const native = getAddress('0xfdAE1bA7C826aBDc4c99903c8056f82a1A04a615')
const abi = parseAbi([
  'function depositFor(address currency,address forAddress,uint256 amount,uint256 broker) payable',
])
export function depositCall(recipient: string, amount: string) {
  const target = getAddress(recipient)
  if (
    [zeroAddress, native, treasury].includes(target) ||
    !/^(0|[1-9]\d{0,14})(\.\d{1,18})?$/.test(amount) ||
    parseEther(amount) <= 0n
  )
    throw Error('Check the trading address and BNB amount.')
  const value = parseEther(amount)
  return {
    to: treasury,
    value,
    data: encodeFunctionData({ abi, functionName: 'depositFor', args: [native, target, value, 0n] }),
  }
}
