import { getAddress, type EIP1193Provider } from 'viem'
import { validTradingAddress } from './account'

export class SelectionError extends Error {}
export function selectionError(error: unknown) {
  return error instanceof SelectionError
    ? error.message
    : 'Check your wallet, choose the account you want and reconnect.'
}

export function injectedWallet() {
  const provider = (window as unknown as { ethereum?: EIP1193Provider }).ethereum
  if (!provider?.request)
    throw new SelectionError(
      'Open blindside in the browser of an EVM wallet or enable your wallet extension, then reconnect.',
    )
  return provider
}

// Only explicit user actions call either method. Ask for account access alone.
// Switching active accounts happens in the provider, never by reordering a
// cached account list or selecting a different signer on the user's behalf.
export async function selectWallet(provider: EIP1193Provider, choose = false) {
  try {
    if (choose) {
      await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })
    }
    const [chosen] = await provider.request({ method: choose ? 'eth_accounts' : 'eth_requestAccounts' })
    const [active] = await provider.request({ method: 'eth_accounts' })
    if (!chosen || !active || !validTradingAddress(chosen) || getAddress(chosen) !== getAddress(active))
      throw new SelectionError('Your wallet selection changed. Choose the account again.')
    return getAddress(active)
  } catch (error) {
    if (error instanceof SelectionError) throw error
    const code = (error as { code?: number })?.code
    if (code === 4001) throw new SelectionError('Connection declined. Reconnect whenever you’re ready.')
    if (code === -32002)
      throw new SelectionError('There is a pending request in your wallet. Open it to finish.')
    if (choose)
      throw new SelectionError('Select the account in your wallet, then use the connect button here.')
    throw new SelectionError('Open your wallet, unlock it and select the account to connect.')
  }
}
