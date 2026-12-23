import { useLiveRead, type LiveRead } from '../live/use-live-read'
import { tradingProvider } from './identity'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  ChartCandlestick,
  CircleUserRound,
  Eye,
  EyeOff,
  Globe,
  LockKeyhole,
  RefreshCw,
  Shield,
  ShieldOff,
  Wallet,
} from 'lucide-react'
import { formatEther, getAddress } from 'viem'
import { COINS, type Coin } from '../markets/market'
import { percent, usePrices, useTrends } from '../live/overview-feed'
import { useWallet, shortAddress } from '../live/WalletSession'
import { loadAccount } from '../live/account'
import { nativeBalance } from '../live/balance-read'
import { reader, type VaultInfo } from '../privacy/release'
import { overviewBalance } from './overview-balance'
import { type Account } from './identity'
import { RecentList, useJournal } from './Recent'

import { Token } from '../ui'
import { ReceiveBNB } from '../live/Balance'
import btc from './assets/btc.png'
import eth from './assets/eth.png'
import sol from './assets/sol.png'

const icons = { BTC: btc, ETH: eth, SOL: sol }
export function CoinIcon({ coin, size = 24 }: { coin: Coin; size?: number }) {
  if (coin === 'BNB' || coin === 'ASTER') return <Token asset={coin} size={size} />
  return <img width={size} height={size} alt="" src={icons[coin]} />
}
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
const volume = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
})
export const usd = (n: number) => money.format(n)
export function units(n?: bigint) {
  if (n === undefined) return '—'
  if (n > 0n && n < 100000000000000n) return '<0.0001 BNB'
  return (
    Number(formatEther(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) +
    ' BNB'
  )
}
function Trend({ coin, down, values }: { coin: Coin; down: boolean; values?: number[] }) {
  if (!values) return <span className="curve">—</span>
  const min = Math.min(...values),
    delta = Math.max(...values) - min
  const d = values
    .map(
      (v, i) =>
        (i ? 'L' : 'M') +
        (i * 142) / (values.length - 1) +
        ' ' +
        (delta ? 26 - (24 * (v - min)) / delta : 14),
    )
    .join(' ')
  return (
    <svg
      className={'curve ' + (down ? 'neg' : 'pos')}
      viewBox="0 0 142 30"
      preserveAspectRatio="none"
      aria-label={coin + ' 24 hour trend'}
      role="img"
    >
      <defs>
        <linearGradient id={'t' + coin} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={d + ' L142 30 H0 Z'} fill={'url(#t' + coin + ')'} />
      <path d={d} stroke="currentColor" fill="none" strokeWidth="1.2" />
    </svg>
  )
}
type Prices = ReturnType<typeof usePrices>
function Status({ feed }: { feed: Prices }) {
  return (
    <span className="market-status" role="status">
      <i data-active={!!feed.data} />
      {feed.data ? 'Markets live' : feed.busy ? 'Updating' : 'Unavailable'}
      <time aria-hidden={!feed.at} style={{ visibility: feed.at ? 'visible' : 'hidden' }}>
        {feed.at ? new Date(feed.at).toLocaleTimeString('en-GB') : '00:00:00'}
      </time>
      <button aria-label="Refresh markets" disabled={feed.busy} onClick={feed.refresh}>
        <RefreshCw size={15} className={feed.busy ? 'spin' : ''} />
      </button>
    </span>
  )
}
function Markets({ feed }: { feed: Prices }) {
  const trends = useTrends()
  return (
    <section className="one-card market-table">
      <div className="one-row">
        <h2>Perpetuals</h2>
        <a href="/perps">
          Open perps <ArrowRight />
        </a>
      </div>
      <div className="asset-row headings">
        <span>Market</span>
        <span>Mark price</span>
        <span>24h change</span>
        <span>24h volume</span>
        <span>24h trend</span>
      </div>
      {COINS.map((coin) => {
        const t = feed.data?.[coin]
        return (
          <a key={coin} className="asset-row" href={'/perps?market=' + coin}>
            <span>
              <CoinIcon coin={coin} />
              {coin}-USDT
            </span>
            <span>{t ? usd(t.mark) : '—'}</span>
            <span className={t ? (t.change < 0 ? 'neg' : 'pos') : ''}>{t ? percent(t.change) : '—'}</span>
            <span>{t ? volume.format(t.volume) : '—'}</span>
            {t ? <Trend coin={coin} down={t.change < 0} values={trends?.[coin]} /> : <span>—</span>}
          </a>
        )
      })}
    </section>
  )
}
const shortcuts = [
  ['/fund-perps?private', 'Private funding', LockKeyhole],
  ['/fund-perps?return', 'Withdraw from Aster', ArrowLeftRight],
  ['/fund-perps', 'Fund Aster', ArrowUpRight],
  ['/verify', 'Verify a payment', BadgeCheck],
  ['/perps', 'Trade perps', ChartCandlestick],
] as const
export function Dashboard({ a, v }: { a: Account; v?: VaultInfo }) {
  const overview = useMemo(() => v && overviewBalance(a, v), [a, v])
  const entries = useJournal(a, v, overview?.keys)
  const [receiving, receive] = useState<string>()
  const [revision, refresh] = useState(0)
  const [state, setBalance] = useState<{
    source: typeof overview
    value?: bigint
    at?: number
    busy: boolean
    failed?: boolean
  }>(() => ({ source: overview, ...overview?.recent(), busy: !!overview }))
  const balance =
    state.source === overview ? state : { busy: true, value: undefined, at: undefined, failed: false }
  useEffect(() => {
    let live = true
    function check() {
      if (!overview || a.signal.aborted || document.hidden) return
      setBalance({ source: overview, ...overview.recent(), busy: true })
      void overview.refresh().then(
        (result) => {
          if (live && !a.signal.aborted) setBalance({ source: overview, ...result, busy: false })
        },
        () => {
          if (live && !a.signal.aborted) setBalance({ source: overview, failed: true, busy: false })
        },
      )
    }
    check()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [a, overview, revision])
  const { connection, connect, disconnect, busy, error, hidden, hide } = useWallet()
  const [pub, setPublic] = useState<{ owner: string; amount?: bigint }>()
  // Same direct venue and trading address as the HTTP balance read. Never
  // share account data through the public snapshot cache or market socket.
  const { data: available, refresh: refreshMargin } = useLiveRead(
    useMemo<LiveRead<number>>(
      () => ({
        interval: 20000,
        async load(signal) {
          const result = await loadAccount(
            a.owner,
            'BNB',
            AbortSignal.any([signal, a.signal]),
            await tradingProvider(a),
            'balances',
          )
          const at = Math.min(result.time, Date.now())
          return { data: Math.min(Number(result.long), Number(result.short)), at, expires: at + 30000 }
        },
        watch: () => () => {},
      }),
      [a],
    ),
    !hidden,
  )
  const feed = usePrices()
  const price = feed.data?.BNB.mark
  useEffect(() => {
    let live = true
    if (connection) {
      const owner = connection.owner
      const read = v
        ? reader.getChainId().then((chain) => {
            if (chain !== v.chainId) throw Error('Unexpected wallet network.')
            return reader.getBalance({ address: getAddress(owner) })
          })
        : nativeBalance(owner, a.signal)
      void read
        .then((amount) => {
          if (live) setPublic({ owner, amount })
        })
        .catch(() => {
          if (live) setPublic({ owner })
        })
    } else setPublic(undefined)
    return () => {
      live = false
    }
  }, [connection, revision, a, v])
  const current = connection && pub?.owner === connection.owner ? pub : undefined
  const amount = current?.amount
  const shielded = balance.value
  const publicValue =
    current && amount === undefined
      ? 'Could not read balance'
      : !hidden && amount !== undefined && price
        ? '≈ ' + usd(Number(formatEther(amount)) * price)
        : ''
  const total = !v ? amount : shielded === undefined ? undefined : shielded + (amount ?? 0n)
  const fmt = (x?: bigint) => (hidden ? '••••' : units(x))
  const actions = [
    ['/shield', 'Shield', Shield],
    ['/send', 'Send', ArrowUpRight],
    ['/receive', 'Receive', ArrowDownLeft],
    ['/withdraw', 'Unshield', ShieldOff],
  ] as const
  return (
    <div className="one-grid one-board">
      <section className="one-card balance-card">
        <div className="balance-head">
          <div className="total-block">
            <span className="balance-label">
              {!v ? 'Public balance' : amount === undefined ? 'Shielded balance' : 'Total balance'}{' '}
              <button aria-label={hidden ? 'Show balances' : 'Hide balances'} onClick={() => hide(!hidden)}>
                {hidden ? <EyeOff /> : <Eye />}
              </button>
              <button
                aria-label="Refresh balances"
                disabled={balance.busy}
                onClick={() => {
                  refresh((n) => n + 1)
                  refreshMargin()
                }}
              >
                <RefreshCw className={balance.busy ? 'spin' : ''} />
              </button>
            </span>
            <strong className="one-total" aria-busy={balance.busy}>
              {fmt(total)}
            </strong>
            {balance.busy && balance.at && !hidden && (
              <small role="status">Checked {new Date(balance.at).toLocaleTimeString()} · Updating…</small>
            )}
            {balance.failed && (
              <small role="alert">
                Couldn’t load shielded balance.{' '}
                <button className="link" onClick={() => refresh((n) => n + 1)}>
                  Retry
                </button>
              </small>
            )}
          </div>
          {v && (
            <div className="split-values">
              <div>
                <span>
                  <Shield />
                  Shielded
                </span>
                <b>{fmt(shielded)}</b>
              </div>
              <div>
                <span>
                  <Globe />
                  Public
                </span>
                <b>{fmt(amount)}</b>
              </div>
            </div>
          )}
        </div>
        {v ? (
          <>
            <div className="quick-links">
              {shortcuts.map(([href, label, Icon]) => (
                <a key={href} href={href}>
                  <Icon />
                  {label}
                </a>
              ))}
            </div>
            <div className="one-actions">
              {actions.map(([url, title, Icon], i) => (
                <a key={url} className={'btn ' + (i ? 'weak' : 'primary')} href={url}>
                  <Icon />
                  {title}
                </a>
              ))}
            </div>
          </>
        ) : (
          <>
            {connection && (
              <div className="one-row wallet-line">
                <div>
                  <Wallet />
                  <div>
                    BNB Smart Chain<small>{hidden ? '••••' : shortAddress(connection.owner)}</small>
                  </div>
                </div>
                <div>
                  <small>{publicValue}</small>
                  <button className="link" onClick={() => disconnect()}>
                    Disconnect
                  </button>
                </div>
              </div>
            )}
            <p>Shielding and private payments will open once the BNB Smart Chain vault is verified.</p>
            {error && <p role="alert">{error}</p>}
            {receiving && receiving === connection?.owner && (
              <ReceiveBNB address={receiving} close={() => receive(undefined)} />
            )}
            <div className="one-actions">
              {connection ? (
                <button className="primary" onClick={() => receive(connection.owner)}>
                  <ArrowDownLeft /> Receive BNB
                </button>
              ) : (
                <button className="primary" disabled={busy} onClick={() => void connect()}>
                  {busy ? 'Connecting…' : 'Connect wallet'}
                </button>
              )}
              <a className="btn weak" href="/verify">
                Verify a payment
              </a>
            </div>
          </>
        )}
      </section>
      <section className="one-card perps-summary">
        <div className="one-row">
          <h2>
            <ChartCandlestick /> Perps
          </h2>
          <Status feed={feed} />
        </div>
        <div className="margin-read">
          <span>Available to trade</span>
          <strong title="Available for either a BNB long or short">
            {hidden
              ? '••••'
              : available === undefined
                ? '—'
                : available.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
                  ' USDT'}
          </strong>
        </div>
        {v ? (
          <div className="one-row wallet-line">
            <div>
              <Wallet />
              <div>
                BNB Smart Chain wallet
                <small>{connection && !hidden ? shortAddress(connection.owner) : ''}</small>
              </div>
            </div>
            {connection ? (
              <div>
                {fmt(amount)}
                <small>{publicValue}</small>
              </div>
            ) : (
              <button className="link" disabled={busy} onClick={() => void connect()}>
                {busy ? 'Connecting…' : 'Connect wallet'}
              </button>
            )}
          </div>
        ) : (
          <div className="one-row wallet-line">
            <div>
              <Wallet /> Trading address
            </div>
            <span>{hidden ? '••••' : shortAddress(a.owner)}</span>
          </div>
        )}
        {v && error && <p role="alert">{error}</p>}
        <div className="one-actions">
          <a className="btn weak" href="/fund-perps">
            <ArrowUpRight />
            Fund perps
          </a>
          <a className="btn weak" href="/profile">
            <CircleUserRound />
            My account
          </a>
        </div>
      </section>
      <Markets feed={feed} />
      {v ? (
        <RecentList entries={entries} v={v} hidden={hidden} />
      ) : (
        <section className="one-card one-stack recent">
          <h2>Public funding</h2>
          <p>Deposit BNB into Aster perps. This links both wallet addresses on BNB Smart Chain.</p>
          <a className="link" href="/fund-perps">
            Fund Aster <ArrowUpRight />
          </a>
          <a className="link" href="/activity">
            Funding history <ArrowRight />
          </a>
        </section>
      )}
    </div>
  )
}
