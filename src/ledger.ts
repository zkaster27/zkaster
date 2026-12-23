import { formatUnits, isAddress, parseUnits, zeroAddress } from 'viem'
import { createNote, proveSpend, isReceipt, type Note, type Receipt } from './proof'
import { openPosition, closePosition, type Position, type Trade, type Market } from './markets'

export const ASSETS = ['BNB', 'USDC', 'ETH', 'BTC'] as const
export type Asset = (typeof ASSETS)[number]
export const NAMES = {
  BNB: 'BNB',
  ASTER: 'Aster',
  USDC: 'USD Coin',
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
}
export const DECIMALS = { BNB: 18, USDC: 6, ETH: 18, BTC: 8 }
export const BUILDER_BPS = 2.5
export const GAS = 100000000000000n
export type Action = 'Shield' | 'Send' | 'Withdraw' | 'Fund' | 'Return'
export type EventKind = Action | 'Receive' | 'Open' | 'Close'
export type Transaction = {
  id: string
  kind: EventKind
  time: number
  asset: Asset
  units: string
  details: string
  recipient?: string
  receipt?: Receipt
  gas?: boolean
  exitFee?: string
  builderFee?: number
  exchangeFee?: number
  pnl?: number
}
export type PaperPosition = Position & { source: 'live' | 'sample' }
export type Profile = {
  name: string
  address: string
  trading: string
  notes: Record<Asset, Note>
  wallet: Record<Asset, string>
  available: number
  positions: PaperPosition[]
  history: Transaction[]
}
export type Vault = { revision: string; profiles: Profile[]; used: string[] }
export type Payment = { recipient: string; asset: Asset; amount: string }
export type Movement = Payment & { kind: Action; bnbPrice: number }

export const fmt = (value: number, digits = 2, min = 0) =>
  value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: min })
export const usd = (value: number) => '$' + fmt(value, 2, 2)
export const signed = (value: number) => (value < 0 ? '−' : '+') + fmt(Math.abs(value), 2, 2) + '%'
export const short = (s: string) => s.slice(0, 6) + '…' + s.slice(-4)
export function amount(value: string | bigint, a: Asset) {
  return formatUnits(BigInt(value), DECIMALS[a])
}
export function units(input: string, a: Asset) {
  if (input.length > 42 || !/^\d+(\.\d+)?$/.test(input) || (input.split('.')[1]?.length ?? 0) > DECIMALS[a])
    throw new Error('Enter a positive amount with up to ' + DECIMALS[a] + ' decimals.')
  const n = parseUnits(input, DECIMALS[a])
  if (n <= 0n || n >= 1n << 128n) throw new Error('Amount is outside the allowed range.')
  return n
}
export function addressValid(s: string) {
  return isAddress(s) && s.toLowerCase() !== zeroAddress
}
const address = () =>
  '0x' +
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (x) => x.toString(16).padStart(2, '0')).join('')
function profile(first: boolean): Profile {
  const notes = {} as Profile['notes'],
    wallet = {} as Profile['wallet']
  const privateQty = first ? ['108.5', '3250', '1.625', '0.025'] : ['15', '400', '0.2', '0.01']
  const history: Transaction[] = []
  ASSETS.forEach((asset, i) => {
    const n = units(privateQty[i], asset)
    notes[asset] = createNote(asset, n)
    wallet[asset] = units(['250', '5000', '2', '0.1'][i], asset).toString()
    history.push({
      id: crypto.randomUUID(),
      time: Date.now() - [27, 105, 1450, 2750][i] * 60000,
      kind: 'Shield',
      asset,
      units: String(n),
      details: 'Opening demo deposit',
    })
  })
  return {
    name: first ? 'Demo wallet' : 'Wallet 2',
    address: address(),
    trading: address(),
    notes,
    wallet,
    history,
    available: first ? 500 : 0,
    positions: [],
  }
}
export function newVault(): Vault {
  return { revision: crypto.randomUUID(), profiles: [profile(true), profile(false)], used: [] }
}

export function maxSpend(p: Profile, kind: Action, a: Asset) {
  if (kind === 'Return') return BigInt(Math.round(p.available * 1e6))
  if (kind === 'Shield') {
    const available = BigInt(p.wallet[a]) - (a === 'BNB' ? GAS : 0n)
    return available > 0n ? available : 0n
  }
  return BigInt(p.notes[a].amount)
}
export function estimate(p: Profile, m: Movement) {
  const { asset, kind, recipient, bnbPrice } = m
  const n = units(m.amount, asset)
  if (kind === 'Send' || kind === 'Withdraw') {
    if (!addressValid(recipient)) throw new Error('Enter a valid, nonzero EVM address or payment link.')
    if (kind === 'Send' && recipient.toLowerCase() === p.address)
      throw new Error('Use a different recipient. Try your other demo wallet.')
  }
  if ((kind === 'Return' && asset !== 'USDC') || (kind === 'Fund' && !['BNB', 'USDC'].includes(asset)))
    throw new Error('Unsupported collateral.')
  if (n > maxSpend(p, kind, asset)) throw new Error('Insufficient ' + asset + ' balance.')
  if (kind !== 'Return' && BigInt(p.wallet.BNB) < GAS)
    throw new Error('Insufficient public BNB for demo gas.')
  const exitFee = (kind === 'Withdraw' || kind === 'Fund') && asset === 'BNB' ? n / 100n : 0n
  const net = n - exitFee
  let credit = 0
  if (kind === 'Fund') {
    // Pin the reviewed conversion at six decimal places. This is a paper quote.
    if (asset === 'BNB' && (!Number.isFinite(bnbPrice) || bnbPrice <= 0))
      throw new Error('No BNB quote available.')
    const micro = asset === 'USDC' ? net : (net * BigInt(Math.round(bnbPrice * 1e6))) / 10n ** 18n
    if (micro < 1n || micro > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error('Choose a larger funding amount.')
    credit = Number(micro) / 1e6
  }
  return { n, exitFee, net, credit }
}
export function record(p: Profile, event: Omit<Transaction, 'id' | 'time'>) {
  const tx = { ...event, id: crypto.randomUUID(), time: Date.now() }
  p.history.unshift(tx)
  return tx
}
export async function move(v: Vault, idx: number, m: Movement) {
  const p = v.profiles[idx]
  const { asset, kind, recipient } = m
  const { n, exitFee, net, credit } = estimate(p, m)
  const add = (to: Profile) => {
    to.notes[asset] = createNote(asset, BigInt(to.notes[asset].amount) + n)
  }
  let receipt: Receipt | undefined, details: string
  if (kind === 'Shield') {
    p.wallet[asset] = String(BigInt(p.wallet[asset]) - n)
    add(p)
    details = 'Public wallet → private balance'
  } else if (kind === 'Return') {
    p.available = Number((p.available - Number(n) / 1e6).toFixed(6))
    add(p)
    details = 'Perps → private balance'
  } else {
    const target = kind === 'Fund' ? p.trading : recipient
    const proof = await proveSpend(p.notes[asset], n, target)
    if (v.used.includes(proof.receipt.nullifier)) throw new Error('Note already spent.')
    v.used.push(proof.receipt.nullifier)
    p.notes[asset] = proof.change
    const other = v.profiles.find((w) => w.address === target.toLowerCase())
    if (kind === 'Send') {
      receipt = proof.receipt
      details = other ? 'Delivered to ' + other.name : 'Simulated external payment'
      if (other) {
        add(other)
        record(other, {
          kind: 'Receive',
          units: String(n),
          asset,
          details: 'Private payment',
          recipient,
          receipt,
        })
      }
    } else if (kind === 'Withdraw') {
      if (other) other.wallet[asset] = String(BigInt(other.wallet[asset]) + net)
      details = amount(net, asset) + ' ' + asset + ' to public address'
    } else {
      p.available = Number((p.available + credit).toFixed(6))
      details = fmt(credit, 6) + ' USDC credited to perps'
    }
  }
  if (kind !== 'Return') p.wallet.BNB = String(BigInt(p.wallet.BNB) - GAS)
  return record(p, {
    kind,
    asset,
    units: String(n),
    details,
    receipt,
    gas: kind !== 'Return',
    recipient: kind === 'Fund' ? p.trading : recipient || undefined,
    exitFee: String(exitFee),
  })
}

export function priceFor(m: Market, side: Trade['side'], closing = false) {
  return ((side === 'long') !== closing ? m.asks : m.bids)[0].price
}
export function tradePaper(p: Profile, m: Market, trade: Trade, closeId?: string) {
  if (m.status === 'stale' || (m.updatedAt && Date.now() - m.updatedAt > 30000))
    throw new Error('Refresh the market before trading.')
  if (trade.coin !== m.coin || (!closeId && trade.leverage > m.maxLeverage))
    throw new Error('Review the selected market and leverage.')
  let result
  if (closeId) {
    const pos = p.positions.find((o) => o.id === closeId && o.coin === m.coin)
    if (!pos) throw new Error('Position already closed or wrong market.')
    if (pos.source && pos.source !== m.status) throw new Error('Close using the original price source.')
    trade = pos
    result = closePosition(pos, priceFor(m, pos.side, true), p.available, BUILDER_BPS)
    p.positions = p.positions.filter((o) => o.id !== pos.id)
  } else {
    result = openPosition(trade, priceFor(m, trade.side), p.available, BUILDER_BPS)
    p.positions.push({ ...result.position, source: m.status })
  }
  p.available = result.available
  return record(p, {
    kind: closeId ? 'Close' : 'Open',
    asset: 'USDC',
    units: String(Math.round(trade.margin * 1e6)),
    details:
      trade.coin +
      ' ' +
      trade.leverage +
      '× ' +
      trade.side +
      ' · ' +
      (m.status === 'live' ? 'Live' : 'Sample') +
      ' price',
    pnl: 'pnl' in result ? result.pnl : undefined,
    exchangeFee: result.exchangeFee,
    builderFee: result.builderFee,
  })
}

export function paymentUrl(p: Payment, origin = location.origin) {
  return origin + '/pay#' + new URLSearchParams(p).toString()
}
export function readPayment(raw: string, origin = location.origin): Payment {
  const url = new URL(raw)
  const params = new URLSearchParams(url.hash.slice(1))
  const recipient = params.get('recipient') ?? '',
    asset = params.get('asset') as Asset,
    amount = params.get('amount') ?? ''
  if (
    url.origin !== origin ||
    url.pathname !== '/pay' ||
    !ASSETS.includes(asset) ||
    !addressValid(recipient) ||
    params.size !== 3 ||
    !params.has('amount')
  )
    throw new Error('Invalid payment request.')
  if (amount) units(amount, asset)
  return { recipient, asset, amount }
}
export function receiptUrl(r: Receipt, origin = location.origin) {
  return (
    origin + '/verify#' + btoa(JSON.stringify(r)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  )
}
export function readReceipt(raw: string) {
  const data = raw.trim().split('#').at(-1)!
  if (!data || data.length > 4500) throw new Error('Invalid receipt link.')
  const r: unknown = JSON.parse(atob(data.replaceAll('-', '+').replaceAll('_', '/')))
  if (!isReceipt(r) || !ASSETS.includes(r.asset as Asset) || !addressValid(r.recipient))
    throw new Error('Invalid receipt.')
  return r
}
