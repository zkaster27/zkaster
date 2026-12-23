import {
  getAddress,
  isAddress,
  numberToHex,
  stringToHex,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem'
import { listingMessage, verifyListing, type Listing, type ListingBody } from './listing'
import { parseRecipient } from './keys'
import { validHash } from './links'
import { selectWallet, SelectionError } from '../live/wallet-choice'
import { network, type VaultInfo } from './release'

export type Payer = { address: Address; provider: EIP1193Provider; maxGasCost?: bigint }
export function publicAddress(s: string) {
  if (!isAddress(s) || s.toLowerCase() === zeroAddress) throw Error('Enter a valid EVM wallet address.')
  return getAddress(s)
}
export async function requireAccount(p: Payer) {
  const [accounts, chain] = await Promise.all([
    p.provider.request({ method: 'eth_accounts' }),
    p.provider.request({ method: 'eth_chainId' }),
  ])
  if (Number(chain) !== network.id || accounts[0]?.toLowerCase() !== p.address.toLowerCase())
    throw Error('The connected account or chain changed. Reconnect the BNB Smart Chain wallet.')
}
export async function connect(choose = false) {
  const provider = (window as unknown as { ethereum?: EIP1193Provider }).ethereum
  if (!provider) throw Error('Open this page in a browser with an EVM wallet.')
  try {
    const address = await selectWallet(provider, choose)
    if (Number(await provider.request({ method: 'eth_chainId' })) !== network.id) {
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: numberToHex(network.id) }],
      })
    }
    const payer = { address, provider }
    await requireAccount(payer)
    return payer
  } catch (e) {
    if (e instanceof SelectionError) throw Error(e.message)
    throw Error('Connect a wallet on BNB Smart Chain, chain ' + network.id + ', and try again.')
  }
}
async function service(path: 'relay' | 'receipt' | 'directory' | 'lookup', body: unknown) {
  const response = await fetch('/api/stealth/privacy/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(path === 'relay' ? 60000 : 12000),
  })
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
    throw Error('The service is unavailable.')
  return response.json()
}
export async function relay(v: VaultInfo, data: Hex) {
  const result = await service('relay', { vault: v.address, data })
  if (!validHash(result?.hash)) throw Error('Relay submission unconfirmed.')
  return result.hash
}
export async function relayTransaction(v: VaultInfo, data: Hex) {
  const result = await service('receipt', { vault: v.address, data })
  if (!validHash(result?.hash))
    throw Error('No relay transaction found yet. Check again or search the vault events.')
  return result.hash
}
export async function lookup(v: VaultInfo, wallet: string) {
  const address = publicAddress(wallet)
  const result = await service('lookup', { deploy: v.deploy, address })
  if (!result?.listing) throw Error('No signed private address found. Ask for a blindside payment link.')
  const listing = await verifyListing(result.listing as Listing, v.chainId, v.deploy)
  if (listing.address !== address || !listing.recipient)
    throw Error('The address listing does not match this account.')
  parseRecipient(listing.recipient)
  return listing.recipient
}
export async function publish(v: VaultInfo, payer: Payer, recipient: string) {
  if (recipient) parseRecipient(recipient)
  const body: ListingBody = {
    chain: v.chainId,
    deploy: v.deploy,
    address: payer.address,
    recipient,
    issued: Date.now(),
  }
  await requireAccount(payer)
  const signature = await payer.provider.request({
    method: 'personal_sign',
    params: [stringToHex(listingMessage(body)), payer.address],
  })
  await requireAccount(payer)
  const listing = await verifyListing({ ...body, signature }, v.chainId, v.deploy)
  const result = await service('directory', listing)
  if (result?.saved !== true) throw Error('The directory update was not confirmed.')
}
