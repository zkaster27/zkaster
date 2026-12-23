import { devices } from './device'
import { recoverTypedDataAddress, zeroAddress, type Hex, type Address, type EIP1193Provider } from 'viem'
import { apiBase } from '../markets/market'
export class OrderError extends Error {}
export function ensure(
  condition: unknown,
  message = 'Could not verify the latest trading data. Refresh and review again.',
): asserts condition {
  if (!condition) throw new OrderError(message)
}

export function orderError(error: unknown): string {
  return error instanceof OrderError
    ? error.message
    : 'Could not verify this request. Check your wallet and refresh the account.'
}

export async function connected(provider: EIP1193Provider, owner: Address) {
  const accounts = await provider.request({ method: 'eth_accounts' })
  ensure(
    Array.isArray(accounts) && accounts[0]?.toLowerCase() === owner.toLowerCase(),
    'Connect the trading wallet for this account and review again.',
  )
  return owner
}

export const pending = new Set<Address>()

export function fresh(ticket: { expiresAt: number }) {
  ensure(Date.now() < ticket.expiresAt, 'Review expired. Check the latest terms again.')
}

let prior = 0
export function nonce() {
  return String((prior = Math.max(prior + 1, Date.now() * 1000)))
}
export function typedMessage(msg: string, chainId: 56 | 1666) {
  return {
    domain: { name: 'AsterSignTransaction', version: '1', chainId, verifyingContract: zeroAddress },
    primaryType: 'Message',
    types: { Message: [{ name: 'msg', type: 'string' }] },
    message: { msg },
  } as const
}
export class Rejected extends OrderError {}
export async function send(path: string, method: string, params: URLSearchParams, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(9000)
  const response = await fetch(apiBase + path + (method === 'GET' ? '?' + params : ''), {
    method,
    body: method === 'GET' ? undefined : params,
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  // Exchange order identifiers can exceed Number.MAX_SAFE_INTEGER.
  const data = JSON.parse(
    (await response.text()).replace(/("(?:orderId|withdrawId|id)"\s*:\s*)(\d+)(?=[,}\s])/g, '$1"$2"'),
  )
  if (Number(data?.code) < 0 && response.status < 500 && ![-1006, -1007].includes(data.code))
    throw new Rejected(
      'Aster declined the request (' + data.code + '). Check the account and market settings.',
    )
  ensure(
    response.ok &&
      data &&
      typeof data === 'object' &&
      data.success !== false &&
      (!('code' in data) || [0, 200].includes(Number(data.code))),
  )
  return data as unknown
}

// Aster v3 uses the EVM chain for registration and its own domain for API calls.
// Registration requires this exact field order, including the empty whitelist.
export async function approveTrading(
  user: Address,
  device: { name: string; address: Address; until: number },
  sign: (data: ReturnType<typeof typedMessage>) => Promise<Hex>,
  signal?: AbortSignal,
) {
  return registerAgent(user, device, sign, signal)
}

export async function registerAgent(
  user: Address,
  device: { name: string; address: Address; until: number },
  sign: (data: ReturnType<typeof typedMessage>) => Promise<Hex>,
  signal?: AbortSignal,
  withdrawalIP?: string,
) {
  const params = new URLSearchParams({
    user,
    nonce: nonce(),
    agentName: device.name,
    agentAddress: device.address,
    expired: String(device.until),
    signatureChainId: '56',
    canSpotTrade: 'false',
    canPerpTrade: String(!withdrawalIP),
    canWithdraw: String(!!withdrawalIP),
    ipWhitelist: withdrawalIP ?? '',
  })
  const data = typedMessage(params.toString(), 56)
  const signature = await sign(data)
  ensure(
    (await recoverTypedDataAddress({ ...data, signature })) === user,
    'Trading owner signature mismatch.',
  )
  params.set('signature', signature)
  await send('registerAndApproveAgent', 'POST', params, signal)
}

type ReadPath =
  | 'account'
  | 'positionRisk'
  | 'openOrders'
  | 'userTrades'
  | 'order'
  | 'leverageBrackets'
  | 'positionSide/dual'
type Action = `GET ${ReadPath}` | 'POST order' | 'DELETE order' | 'POST leverage'
export async function request(
  provider: EIP1193Provider,
  owner: Address,
  action: Action,
  fields: Record<string, string> = {},
  signal?: AbortSignal,
  expiresAt?: number,
) {
  const [method, path] = action.split(' ')
  const agent = devices.get(provider)
  ensure(
    agent && agent.owner === owner && agent.until > Date.now(),
    'Enable Aster trading on this device first.',
  )
  await connected(provider, owner)
  const params = new URLSearchParams({ ...fields, user: owner, signer: agent.address, nonce: nonce() })
  if (method !== 'GET') {
    ensure(expiresAt && expiresAt > Date.now(), 'Review expired.')
    params.set('nonceWindow', String(Math.min(9000, expiresAt - Date.now())))
  }
  params.sort()
  const data = typedMessage(params.toString(), 1666)
  const signature = await agent.sign(data)
  ensure((await recoverTypedDataAddress({ ...data, signature })) === agent.address)
  await connected(provider, owner)
  ensure(
    agent === devices.get(provider) && agent.until > Date.now() && (!expiresAt || expiresAt > Date.now()),
  )
  params.set('signature', signature)
  return send(path, method, params, signal)
}
