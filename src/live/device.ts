import type { Address, EIP1193Provider, Hex } from 'viem'
import type { typedMessage } from './trading-venue'
export type Agent = {
  owner: Address
  address: Address
  until: number
  sign: (data: ReturnType<typeof typedMessage>) => Promise<Hex>
}
export const devices = new WeakMap<EIP1193Provider, Agent>()
