import {
  createPublicClient,
  formatEther,
  getAddress,
  http,
  numberToHex,
  zeroHash,
  type Address,
  type EIP1193Provider,
  type Hash,
} from 'viem'
import { bscMainnet } from '../bsc.ts'
import { switchToBsc } from '../bsc-wallet'

export { treasury } from './deposit-call.ts'
import { treasury, depositCall } from './deposit-call.ts'
const client = createPublicClient({
  cacheTime: 0,
  ccipRead: false,
  transport: http(bscMainnet.rpc, {
    retryCount: 0,
    timeout: 9500,
    fetchOptions: {
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    },
  }),
})
type Deposit = ReturnType<typeof depositCall> & {
  from: Address
  recipient: Address
  expires: number
  gas: bigint
  gasPrice: bigint
}
const reviews = new WeakMap<Deposit, EIP1193Provider>()
async function wallet(provider: EIP1193Provider, from: Address) {
  const [chain, accounts] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_accounts' }),
  ])
  if (Number(chain) !== bscMainnet.id || !accounts[0] || getAddress(accounts[0]) !== from)
    throw Error('Wallet or network changed. Review the deposit again.')
}
export async function reviewDeposit(
  provider: EIP1193Provider,
  owner: string,
  target: string,
  amount: string,
) {
  const from = getAddress(owner),
    recipient = getAddress(target),
    tx = depositCall(target, amount)
  if (Number(await provider.request({ method: 'eth_chainId' })) !== bscMainnet.id) await switchToBsc(provider)
  await wallet(provider, from)
  const [chain, balance, code, gasPrice] = await Promise.all([
    client.getChainId(),
    client.getBalance({ address: from }),
    client.getCode({ address: treasury }),
    client.getGasPrice(),
  ])
  if (chain !== 56 || !code || code === '0x')
    throw Error('Unable to verify the Aster contract on BNB Smart Chain.')
  if (balance <= tx.value) throw Error('Leave enough BNB in the wallet for gas.')
  const gas = ((await client.estimateGas({ account: from, ...tx })) * 12n) / 10n
  if (balance < tx.value + gas * gasPrice) throw Error('Insufficient BNB to cover this deposit and gas.')
  await wallet(provider, from)
  const ticket = Object.freeze({ ...tx, from, recipient, gas, gasPrice, expires: Date.now() + 60000 })
  reviews.set(ticket, provider)
  return ticket
}
export type Receipt = { hash: Hash; from: Address; recipient: Address; amount: string; at: number }
const validHash = (h: string) => /^0x[0-9a-f]{64}$/i.test(h) && h !== zeroHash
export async function submitDeposit(
  provider: EIP1193Provider,
  t: Deposit,
  confirmed: true,
): Promise<Receipt> {
  if (confirmed !== true || reviews.get(t) !== provider) throw Error('Review this deposit first.')
  reviews.delete(t)
  await wallet(provider, t.from)
  if (Date.now() >= t.expires || document.hidden) throw Error('Review expired. Check your deposit again.')
  const hash = await provider.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from: t.from,
        to: t.to,
        chainId: 56,
        value: numberToHex(t.value),
        data: t.data,
        gas: numberToHex(t.gas),
      },
    ],
  })
  if (!validHash(hash)) throw Error('No valid transaction hash. Check your wallet before retrying.')
  const receipt = { hash, from: t.from, recipient: t.recipient, amount: formatEther(t.value), at: Date.now() }
  try {
    localStorage.setItem('blindside.aster.deposit.' + hash, JSON.stringify(receipt))
  } catch {
    /* still display the hash */
  }
  return receipt
}
export type Review = Awaited<ReturnType<typeof reviewDeposit>>
export function deposits(owner: string) {
  const rows: Receipt[] = []
  try {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith('blindside.aster.deposit.'))) {
      try {
        const item: Receipt = JSON.parse(localStorage.getItem(key)!)
        if (!validHash(item.hash) || !key.endsWith(item.hash) || !Number.isSafeInteger(item.at)) continue
        depositCall(item.recipient, item.amount)
        if ([getAddress(item.from), getAddress(item.recipient)].includes(getAddress(owner))) rows.push(item)
      } catch {
        /* skip damaged entries */
      }
    }
  } catch {
    /* storage unavailable */
  }
  return rows.sort((a, b) => b.at - a.at)
}
export async function confirmDeposit(item: Receipt) {
  const tx = depositCall(item.recipient, item.amount)
  const [chain, receipt, actual] = await Promise.all([
    client.getChainId(),
    client.waitForTransactionReceipt({ hash: item.hash, confirmations: 3, timeout: 45000 }),
    client.getTransaction({ hash: item.hash }),
  ])
  if (
    chain !== 56 ||
    actual.chainId !== 56 ||
    receipt.transactionHash !== item.hash ||
    actual.from.toLowerCase() !== item.from.toLowerCase() ||
    actual.to?.toLowerCase() !== treasury.toLowerCase() ||
    actual.value !== tx.value ||
    actual.input !== tx.data
  )
    throw Error('Unexpected transaction. Check your wallet.')
  return receipt.status === 'success'
}
