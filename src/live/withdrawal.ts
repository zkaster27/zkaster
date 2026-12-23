import {
  getAddress,
  isAddress,
  zeroAddress,
  parseEther,
  formatEther,
  recoverTypedDataAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { ownerSigner, type Account } from '../account/identity'
import { connected, ensure, nonce, registerAgent, send, typedMessage, Rejected } from './trading-venue'
import { switchToBsc } from '../bsc-wallet'

type Source = { owner: Address; provider: EIP1193Provider } | { owner: Address; account: Account }
type Terms = { asset: string; amount: string; receiver: Address; fee: string }
type Limits = {
  balances: Record<string, { chainBalances: Record<string, { perpMaxWithdrawAmount: string }> }>
}
export type Activity = {
  chainId: number
  id: string
  type: string
  state: string
  amount: string
  asset: string
  time: number
  txHash?: string
}
const publicApi = 'https://www.asterdex.com/bapi/futures/v1/public/future/aster/'
async function get(url: string, signal: AbortSignal) {
  const res = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  ensure(res.ok, 'Could not load withdrawal data.')
  return res.json()
}
const decimal = (s: string) => typeof s === 'string' && /^(0|[1-9]\d{0,30})(\.\d{1,18})?$/.test(s)
export function withdrawalAction(t: Terms, userNonce: string) {
  return {
    domain: { name: 'Aster', version: '1', chainId: 56, verifyingContract: zeroAddress },
    primaryType: 'Action',
    types: {
      Action: [
        { name: 'type', type: 'string' },
        { name: 'destination', type: 'address' },
        { name: 'destination Chain', type: 'string' },
        { name: 'token', type: 'string' },
        { name: 'amount', type: 'string' },
        { name: 'fee', type: 'string' },
        { name: 'nonce', type: 'uint256' },
        { name: 'aster chain', type: 'string' },
      ],
    },
    message: {
      type: 'Withdraw',
      destination: t.receiver,
      'destination Chain': 'BSC',
      token: t.asset,
      amount: t.amount,
      fee: t.fee,
      nonce: BigInt(userNonce),
      'aster chain': 'Mainnet',
    },
  } as const
}
const domainFields = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
]
async function authorize(
  source: Source,
  data: ReturnType<typeof typedMessage> | ReturnType<typeof withdrawalAction>,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if ('account' in source) {
    const signer = ownerSigner(source.account)
    // Narrow each typed-data schema for viem.
    if (data.primaryType === 'Action') return signer.signTypedData(data)
    return signer.signTypedData(data)
  }
  const { provider, owner } = source
  await connected(provider, owner)
  if (Number(await provider.request({ method: 'eth_chainId' })) !== 56) await switchToBsc(provider)
  await connected(provider, owner)
  const json = JSON.stringify({ ...data, types: { ...data.types, EIP712Domain: domainFields } }, (_, v) =>
    typeof v === 'bigint' ? String(v) : v,
  )
  const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [owner, json] })
  await connected(provider, owner)
  signal.throwIfAborted()
  return signature
}
async function fee(asset: string, signal: AbortSignal) {
  const response = await get(
    publicApi +
      'estimate-withdraw-fee?chainId=56&network=EVM&currency=' +
      encodeURIComponent(asset) +
      '&accountType=perp',
    signal,
  )
  const value = String(response.data?.gasCost)
  ensure(response.success && decimal(value), 'Fee unavailable. Refresh your withdrawal.')
  return formatEther(parseEther(value))
}

// Aster requires an IP-bound API wallet in addition to the owner's signed Action.
// Keep its secret in this closure only. No keys or signed payloads go to the app server.
export async function openWithdrawals(source: Source, abort: AbortSignal) {
  const { owner } = source
  const signal = 'account' in source ? AbortSignal.any([abort, source.account.signal]) : abort
  const [network, listed] = await Promise.all([
    get('https://api.ipify.org/?format=json', signal),
    get(publicApi + 'withdraw/assets?chainIds=56&networks=EVM&accountType=perp', signal),
  ])
  const ip = network.ip
  ensure(
    typeof ip === 'string' &&
      /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) &&
      ip.split('.').every((x: string) => Number(x) < 256),
    'Unable to verify the withdrawal IP.',
  )
  ensure(listed.success && Array.isArray(listed.data), 'Withdrawal assets unavailable.')
  const assets = new Map<string, number>()
  for (const row of listed.data) {
    if (
      row.chainId === 56 &&
      row.network === 'EVM' &&
      /^[A-Za-z0-9_]+$/.test(row.name) &&
      Number.isInteger(row.decimals) &&
      row.decimals >= 0
    )
      assets.set(row.name, row.decimals)
  }
  ensure(assets.size, 'No assets listed on BNB Smart Chain.')
  const agent = privateKeyToAccount(generatePrivateKey()),
    until = Date.now() + 86400000
  await registerAgent(
    owner,
    { name: 'BW' + agent.address.slice(2, 14), address: agent.address, until },
    (data) => authorize(source, data, signal),
    signal,
    ip,
  )
  async function api(
    path: 'user-withdraw-info' | 'deposit-withdraw-history' | 'user-withdraw',
    fields: Record<string, string> = {},
    beforeSend?: () => void,
  ) {
    signal.throwIfAborted()
    ensure(Date.now() < until, 'Refresh withdrawal access.')
    const params = new URLSearchParams({ ...fields, nonce: nonce(), user: owner, signer: agent.address })
    params.sort()
    params.set('signature', await agent.signTypedData(typedMessage(params.toString(), 1666)))
    signal.throwIfAborted()
    beforeSend?.()
    return send('aster/' + path, 'POST', params, signal)
  }
  async function balances() {
    const result = (await api('user-withdraw-info')) as Limits
    ensure(result.balances && typeof result.balances === 'object', 'Withdrawal balances unavailable.')
    return Object.fromEntries(
      [...assets.keys()].map((symbol) => {
        const max = result.balances[symbol]?.chainBalances?.['56']?.perpMaxWithdrawAmount ?? '0'
        ensure(decimal(max))
        return [symbol, formatEther(parseEther(max))]
      }),
    )
  }
  async function history() {
    const rows = await api('deposit-withdraw-history')
    ensure(Array.isArray(rows))
    return (rows as Activity[]).filter(
      (row) =>
        Number(row.chainId) === 56 &&
        ['WITHDRAW', 'DEPOSIT'].includes(row.type) &&
        typeof row.asset === 'string' &&
        decimal(row.amount) &&
        typeof row.state === 'string',
    )
  }
  const reviews = new WeakSet<Terms>()
  async function review(asset: string, raw: string, address: string) {
    ensure(
      isAddress(address) && getAddress(address) !== zeroAddress,
      'Enter a valid BNB Smart Chain address.',
    )
    ensure(
      assets.has(asset) &&
        decimal(raw) &&
        parseEther(raw) > 0n &&
        (raw.split('.')[1]?.length ?? 0) <= assets.get(asset)!,
      'Check the amount and asset precision.',
    )
    const [limits, cost] = await Promise.all([balances(), fee(asset, signal)])
    ensure(parseEther(raw) <= parseEther(limits[asset]), 'Amount exceeds the current withdrawal limit.')
    ensure(parseEther(raw) > parseEther(cost), 'The withdrawal must cover the fee.')
    const t = Object.freeze({
      asset,
      amount: formatEther(parseEther(raw)),
      receiver: getAddress(address),
      fee: cost,
    })
    reviews.add(t)
    return t
  }
  let pending = false
  async function submit(t: Terms) {
    ensure(!pending && reviews.delete(t), 'Review the withdrawal again.')
    pending = true
    let sent = false
    try {
      const check = await review(t.asset, t.amount, t.receiver)
      ensure(check.fee === t.fee, 'Fee changed. Review the updated fee.')
      const userNonce = nonce(),
        action = withdrawalAction(t, userNonce)
      const userSignature: Hex = await authorize(source, action, signal)
      ensure(
        (await recoverTypedDataAddress({ ...action, signature: userSignature })) === owner,
        'Withdrawal signature mismatch.',
      )
      const response = (await api('user-withdraw', { chainId: '56', ...t, userNonce, userSignature }, () => {
        sent = true
      })) as { withdrawId: string }
      ensure(typeof response.withdrawId === 'string' && response.withdrawId.length > 0)
      return response.withdrawId
    } catch (error) {
      if (sent && !(error instanceof Rejected)) return null
      throw error
    } finally {
      pending = false
    }
  }
  return { balances, history, review, submit, owner, until }
}
export type WithdrawalSession = Awaited<ReturnType<typeof openWithdrawals>>
export type Review = Awaited<ReturnType<WithdrawalSession['review']>>
