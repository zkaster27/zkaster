import { bscMainnet } from '../bsc.ts'
import { createPublicClient, formatEther, getAddress, http, isAddress, zeroAddress } from 'viem'

// https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/
const endpoint = bscMainnet.rpc
export function walletAddress(account?: string) {
  return account && isAddress(account) && account !== zeroAddress ? getAddress(account) : undefined
}

export async function nativeBalance(account: string, signal: AbortSignal): Promise<bigint> {
  const address = walletAddress(account)
  if (!address) throw Error('Invalid BNB Smart Chain address.')
  const client = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(endpoint, {
      retryCount: 0,
      timeout: 8000,
      fetchOptions: {
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      },
    }),
  })
  // Verify the endpoint before disclosing the address. Only request native BNB.
  if ((await client.getChainId()) !== bscMainnet.id)
    throw Error('Unexpected network. Expected BNB Smart Chain.')
  signal.throwIfAborted()
  const balance = await client.request({ method: 'eth_getBalance', params: [address, 'latest'] })
  signal.throwIfAborted()
  if (typeof balance !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(balance))
    throw Error('Invalid balance.')
  return BigInt(balance)
}

export function bnbText(wei: bigint) {
  const [whole, decimal] = formatEther(wei).split('.')
  return BigInt(whole).toLocaleString('en-US') + (decimal ? '.' + decimal : '')
}
export function estimate(wei: bigint, price?: number) {
  if (!price || price <= 0 || !Number.isFinite(price)) return
  const usd = Number(formatEther(wei)) * price
  if (!Number.isFinite(usd)) return
  if (wei > 0n && usd < 0.01) return '< $0.01'
  return '≈ ' + usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}
