import { DepositHistory } from './AsterFunding'
import {
  ArrowRightLeft,
  BadgeCheck,
  ChartCandlestick,
  Undo2,
  Shield,
  ArrowRight,
  ChevronRight,
  RefreshCw,
} from 'lucide-react'
import { COINS, type Coin, type Tickers } from '../markets/market'
import { price } from '../Chart'
import { Token } from '../ui'
import Balance from './Balance'
import { useWallet } from './WalletSession'
import { percent, usePrices, useTrends } from './overview-feed'
import './dashboard.css'

import { WalletHome } from './WalletHome'
function QuickActions() {
  return (
    <section className="panel wallet-tools quick-actions-strip" aria-label="Account tools">
      <a href="/fund-perps">
        <Shield size={16} />
        Private funding
      </a>
      <a href="/funding?direction=return">
        <Undo2 size={16} />
        Withdraw from Aster
      </a>
      <a href="/funding">
        <ArrowRightLeft size={16} />
        Deposit BNB
      </a>
      <a href="/verify">
        <BadgeCheck size={16} />
        Verify a payment
      </a>
      <a href="/perps?external">
        <ChartCandlestick size={16} />
        Trade perps
      </a>
    </section>
  )
}

function Trend({ coin, down, values }: { coin: Coin; down: boolean; values?: number[] }) {
  if (!values)
    return (
      <span className="market-trend" aria-hidden="true">
        —
      </span>
    )
  const min = Math.min(...values),
    max = Math.max(...values)
  const points = values
    .map((value, i) => {
      const x = (i * 110) / (values.length - 1)
      const y = min === max ? 16 : 29 - ((value - min) * 26) / (max - min)
      return x.toFixed(1) + ',' + y.toFixed(1)
    })
    .join(' ')
  const id = 'fill-' + coin
  return (
    <svg
      viewBox="0 0 110 34"
      className={'market-trend ' + (down ? 'neg' : 'pos')}
      aria-hidden="true"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={'0,34 ' + points + ' 110,34'} fill={'url(#' + id + ')'} />
      <polyline
        points={points}
        stroke="currentColor"
        strokeWidth="1.45"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

const volume = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
})
function Markets({ prices }: { prices?: Tickers }) {
  const trends = useTrends()
  return (
    <section className="panel overview-markets" aria-label="Perpetual markets">
      <div className="line overview-heading">
        <h2>Perpetuals</h2>
        <a className="link" href="/perps?external">
          Open perps <ArrowRight size={15} />
        </a>
      </div>
      <div className="market-grid market-head" aria-hidden="true">
        <span>Market</span>
        <span>Mark price</span>
        <span>24h change</span>
        <span className="volume">24h volume</span>
        <span className="market-trend">24h trend</span>
      </div>
      {COINS.map((coin) => {
        const ticker = prices?.[coin]
        return (
          <a key={coin} href={'/perps?market=' + coin} className="market-grid ticker-row">
            <span className="ticker-name">
              <Token asset={coin} size={29} />
              <b>
                {coin}
                <span>-USDT</span>
              </b>
            </span>
            <span className="ticker-price">
              <span className="site-sr">Mark price </span>
              {ticker ? '$' + price(ticker.mark) : '—'}
            </span>
            <span className={!ticker ? '' : ticker.change < 0 ? 'neg' : 'pos'}>
              <span className="site-sr">24 hour change </span>
              {ticker ? percent(ticker.change) : '—'}
            </span>
            <span className="volume">
              <span className="site-sr">24 hour volume </span>
              {ticker ? volume.format(ticker.volume) : '—'}
            </span>
            {ticker ? (
              <Trend coin={coin} down={ticker.change < 0} values={trends?.[coin]} />
            ) : (
              <span className="market-trend">—</span>
            )}
            <ChevronRight size={15} />
          </a>
        )
      })}
    </section>
  )
}

function ActivityOverview() {
  const { connection, hidden } = useWallet()
  return (
    <section className="panel activity-overview" style={{ padding: 20 }}>
      {connection && !hidden ? <DepositHistory owner={connection.owner} /> : <h2>Funding activity</h2>}
      <a className="link" href="/activity?external">
        View deposits <ArrowRight size={15} />
      </a>
    </section>
  )
}
export default function Dashboard() {
  const { data, at, busy, refresh } = usePrices()
  const { connection } = useWallet()
  return (
    <main className="container overview">
      <div className="line page-heading">
        <h1>Overview</h1>
        <div className="feed-status">
          <span className={'status' + (data ? ' live' : '')}>
            <i />
            {data ? 'Markets live' : busy ? 'Updating markets' : 'Markets unavailable'}
          </span>
          <time
            style={{ visibility: at ? 'visible' : 'hidden' }}
            aria-hidden={!at}
            dateTime={at ? new Date(at).toISOString() : undefined}
          >
            {at ? new Date(at).toLocaleTimeString([], { hour12: false }) : '00:00:00'}
          </time>
          <button
            type="button"
            className="icon"
            aria-label="Refresh markets"
            disabled={busy}
            onClick={refresh}
          >
            <RefreshCw size={15} className={busy ? 'spin' : ''} />
          </button>
        </div>
      </div>
      <div className="overview-grid">
        <WalletHome />
        <Balance price={data?.BNB.mark} change={data?.BNB.change} busy={busy} />
        <QuickActions />
        <Markets prices={data} />
        <ActivityOverview key={connection?.owner} />
      </div>
    </main>
  )
}
