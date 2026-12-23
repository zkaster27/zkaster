import { recoverMessageAddress, type Address, type Hex } from 'viem'

export const walletPrefix = 'blindside | '

// The prompt is part of the signed bytes. Only verification accepts the previous
// wording, so saved listings, payout requests and older open tabs keep working.
export async function matchesWalletSignature(message: string, signature: Hex, signer: Address) {
  if (!message.startsWith(walletPrefix)) return false
  const matches = async (text: string) =>
    (await recoverMessageAddress({ message: text, signature }).catch(() => null)) === signer
  if (await matches(message)) return true
  const body = message.slice(walletPrefix.length)
  return matches('Stealth | ' + body)
}
