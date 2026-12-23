import { useMemo, useContext, useEffect, useState } from 'react'
import { ViewContext } from '../account/navigation'
import { Maximize, Minimize, ArrowUpRight, ChevronDown, RefreshCw } from 'lucide-react'
import { Chart, price } from '../Chart'
import {
  COINS,
  INTERVALS,
  loadChart,
  loadDepth,
  type Coin,
  type Interval,
  type Market,
  type MarketDepth,
} from '../markets/market'
import { PairSelect, Token } from '../ui'
import { TradingAccount } from './TradingAccount'
import { getTradingTarget } from './trading-target'
import { depthStream, chartStream } from '../markets/stream'
import { useLiveRead } from './use-live-read'
import './market.css'

type Props = {
  workspace?: (coin: Coin, detail: HTMLDivElement | null, market?: Market) => import('react').ReactNode
  expanded?: boolean
  onPrice?: (price: number | undefined) => void
}

const decimal = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 6 })

function OrderBook({ market }: { market: MarketDepth }) {
  const asks = market.asks.slice(0, 8).reverse()
  const bids = market.bids.slice(0, 8)
  const largest = Math.max(...[...asks, ...bids].map((level) => level.size))
  const rows = (levels: typeof asks, side: 'ask' | 'bid') =>
    levels.map((level, index) => (
      <div className={'book-row ' + side} key={side + index}>
        <div style={{ width: (100 * level.size) / largest + '%' }} />
        <span>{price(level.price)}</span>
        <span>{decimal(level.size)}</span>
      </div>
    ))
  return (
    <>
      <div className="line labels">
        <span>Price (USDT)</span>
        <span>Size ({market.coin})</span>
      </div>
      {rows(asks, 'ask')}
      <div className="line book-mid">
        <b>{price(market.mark)}</b>
        <span>Spread {decimal(market.asks[0].price - market.bids[0].price)}</span>
      </div>
      {rows(bids, 'bid')}
    </>
  )
}

export function MarketPanel({ expanded = false, onPrice, workspace }: Props) {
  const [large, expand] = useState(false)
  const [detail, mount] = useState<HTMLDivElement | null>(null)
  const views = useContext(ViewContext)
  const [coin, setCoin] = useState<Coin>(() => {
    const initial =
      typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('market')
    return (
      COINS.find((item) => item === initial) ??
      views?.coin ??
      (expanded && !workspace && typeof window !== 'undefined' ? getTradingTarget()?.coin : undefined) ??
      'BNB'
    )
  })
  const [interval, setInterval] = useState<Interval>(() => {
    const initial = typeof window !== 'undefined' && new URLSearchParams(location.search).get('interval')
    return INTERVALS.find((step) => step === initial) ?? views?.interval ?? '1h'
  })
  useEffect(() => {
    if (views) {
      views.coin = coin
      views.interval = interval
    }
  }, [views, coin, interval])
  function changeInterval(next: Interval) {
    setInterval(next)
    if (expanded && views) {
      const url = new URL(location.href)
      url.searchParams.set('interval', next)
      history.replaceState(history.state, '', url)
    }
  }
  // Changing interval replaces only the candle subscription.
  const depth = useLiveRead(
    useMemo(
      () => ({
        interval: 10000,
        watch: depthStream(coin),
        async load(signal: AbortSignal) {
          const data = await loadDepth(coin, signal)
          if (!data.updatedAt) throw Error('Missing market timestamp')
          const at = Math.min(data.updatedAt, Date.now())
          return { data, at, expires: at + 30000 }
        },
      }),
      [coin],
    ),
  )
  const series = useLiveRead(
    useMemo(
      () => ({
        interval: 10000,
        watch: chartStream(coin, interval),
        async load(signal: AbortSignal) {
          const { candles: data, expires } = await loadChart(coin, interval, signal)
          return { data, at: Date.now(), expires }
        },
      }),
      [coin, interval],
    ),
  )
  const market = depth.data
  const chart = market && series.data ? { ...market, interval, candles: series.data } : undefined
  const busy = depth.busy || series.busy
  function refresh() {
    if (!market || chart) depth.refresh()
    if (!series.data || chart) series.refresh()
  }
  const bnbPrice = market?.marks.BNB
  useEffect(() => {
    onPrice?.(bnbPrice)
  }, [onPrice, bnbPrice])

  const status = market ? 'Live' : busy ? 'Loading' : 'Unavailable'
  function changeCoin(next: Coin) {
    setCoin(next)
    if (expanded) {
      const url = new URL(location.href)
      url.searchParams.set('market', next)
      history.replaceState(history.state, '', url)
    }
  }
  const panel = workspace ? (
    <section
      className={'one-card terminal-chart' + (large ? ' expanded-chart' : '')}
      aria-label="Perpetuals market"
    >
      <div className="market-stats">
        <PairSelect market={{ coin }} onCoin={changeCoin} coins={COINS} />
        <div>
          Mark price<b>{market ? '$' + price(market.mark) : '—'}</b>
        </div>
        <div>
          24h change
          <b className={market ? (market.change24h < 0 ? 'neg' : 'pos') : ''}>
            {market ? (market.change24h > 0 ? '+' : '') + market.change24h.toFixed(2) + '%' : '—'}
          </b>
        </div>
        <div>
          24h volume
          <b>
            {market
              ? market.volume24h.toLocaleString('en-US', {
                  notation: 'compact',
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: 2,
                })
              : '—'}
          </b>
        </div>
        <div>
          Funding rate<b>{market ? market.funding.toFixed(4) + '%' : '—'}</b>
        </div>
      </div>
      <div className="chart-controls">
        {INTERVALS.map((i) => (
          <button aria-pressed={i === interval} key={i} onClick={() => changeInterval(i)}>
            {i}
          </button>
        ))}
        <button className="icon" aria-label="Refresh market" disabled={busy} onClick={refresh}>
          <RefreshCw size={15} className={busy ? 'spin' : ''} />
        </button>
        <button
          className="icon"
          aria-label={large ? 'Collapse chart' : 'Expand chart'}
          onClick={() => expand(!large)}
        >
          {large ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
      </div>
      {chart ? (
        <Chart market={chart} />
      ) : (
        <div role="status" className="empty-chart">
          {busy ? 'Loading ' + coin + ' market…' : market ? 'Chart unavailable.' : 'Market data unavailable.'}
          {!busy && (
            <button className="link" onClick={refresh}>
              {market ? 'Retry chart' : 'Refresh prices'}
            </button>
          )}
        </div>
      )}
    </section>
  ) : (
    <section className="panel mini-perps live-market" aria-label="Perpetuals market">
      <div className="line">
        <h2>Perps</h2>
        <div className="source">
          <span className={'status' + (market ? ' live' : '')} role="status">
            <i />
            {status}
          </span>
          <span className="split" />
          <Token asset="ASTER" size={16} />
          Aster
          <button
            type="button"
            className="icon"
            title="Refresh market"
            aria-label={busy ? 'Refreshing market' : 'Refresh market'}
            onClick={refresh}
            disabled={busy}
          >
            <RefreshCw size={15} className={busy ? 'spin' : ''} />
          </button>
        </div>
      </div>
      <div className="line mini-info">
        <PairSelect market={{ coin }} onCoin={changeCoin} coins={COINS} />
        <label className="interval">
          {interval}
          <ChevronDown size={14} />
          <select
            aria-label="Chart interval"
            value={interval}
            onChange={(e) => changeInterval(e.target.value as Interval)}
          >
            {INTERVALS.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
      </div>
      {market && (
        <div className="mini-price" title="Mark price and 24h change">
          ${price(market.mark)}
          <span className={market.change24h >= 0 ? 'pos' : 'neg'}>
            {market.change24h < 0 ? '−' : '+'}
            {Math.abs(market.change24h).toFixed(2)}%
          </span>
        </div>
      )}
      {chart ? (
        <Chart market={chart} compact={!expanded} />
      ) : (
        <div className={'chart market-empty' + (expanded ? '' : ' compact')}>
          {busy ? (
            <p>Loading {coin} market…</p>
          ) : (
            <div className="market-retry">
              <p>
                {market
                  ? 'Chart unavailable. Prices are still updating.'
                  : navigator.onLine
                    ? 'Market data unavailable. Prices will refresh automatically.'
                    : 'Reconnect to load current prices.'}
              </p>
              <button className="weak" type="button" onClick={refresh}>
                {market ? 'Retry chart' : 'Refresh prices'}
              </button>
            </div>
          )}
        </div>
      )}
      {!workspace && (
        <div className="mini-actions">
          <a href="/funding" className="btn">
            Fund perps
          </a>
          <a className="btn primary" href={expanded ? '#trade' : '/perps?market=' + coin + '#trade'}>
            Trade {coin} <ArrowUpRight size={17} />
          </a>
        </div>
      )}
    </section>
  )
  if (workspace)
    return (
      <div className="one-grid one-market">
        <div className="one-terminal">
          {panel}
          <div ref={mount} className="trading-account one-ledger" />
        </div>
        {workspace(coin, detail, chart)}
      </div>
    )
  if (!expanded) return panel
  return (
    <>
      <div className="live-market-grid">
        {panel}
        <section className="panel book live-market-book">
          <h2>Order book</h2>
          {market ? <OrderBook market={market} /> : <p className="market-empty">{status}</p>}
        </section>
      </div>
      <TradingAccount coin={coin} market={chart} />
    </>
  )
}
