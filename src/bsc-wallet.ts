import { numberToHex, type EIP1193Provider } from 'viem'
import { bscMainnet } from './bsc.ts'
const chainId = numberToHex(bscMainnet.id)
const switchNeeded = 'Select BNB Smart Chain in your wallet.'
export async function switchToBsc(provider: EIP1193Provider) {
  const change = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  try {
    await change()
  } catch (e) {
    if ((e as { code?: number })?.code !== 4902) throw new Error(switchNeeded)
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: bscMainnet.name,
          rpcUrls: [bscMainnet.rpc],
          blockExplorerUrls: [bscMainnet.explorer],
          nativeCurrency: bscMainnet.nativeCurrency,
        },
      ],
    })
    if (Number(await provider.request({ method: 'eth_chainId' })) !== bscMainnet.id) await change()
  }
  if (Number(await provider.request({ method: 'eth_chainId' })) !== bscMainnet.id)
    throw new Error(switchNeeded)
}
