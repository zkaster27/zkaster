import { useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, CandlestickChart, Minus, Plus } from 'lucide-react'
import {
  COINS,
  INTERVALS,
  previewTrade,
  sampleMarket,
  closePosition,
  pnl,
  type Market,
  type Coin,
  type Interval,
  type Trade,
} from './markets'
import {
  BUILDER_BPS,
  fmt,
  priceFor,
  short,
  signed,
  tradePaper,
  usd,
  type Profile,
  type PaperPosition,
} from './ledger'
import { Chart, price } from './Chart'
import { Modal, PairSelect, Row, Status, Token } from './ui'
import type { Open, Save } from './App'

type Props = {
  p: Profile
  idx: number
  market: Market
  onCoin: (c: Coin) => void
  onInterval: (i: Interval) => void
  open: Open
  save: Save
}
function Book({ market: m }: { market: Market }) {
  const asks = m.asks.slice(0, 8).reverse(),
    bids = m.bids.slice(0, 8)
  const max = Math.max(...[...asks, ...bids].map((l) => l.size))
  const rows = (levels: typeof asks, side: string) =>
    levels.map((l, i) => (
      <div className={'book-row ' + side} key={side + i}>
        <div style={{ width: (l.size * 100) / max + '%' }} />
        <span>{price(l.price)}</span>
        <span>{fmt(l.size, 4)}</span>
      </div>
    ))
  return (
    <section className="panel book">
      <h2>Order book</h2>
      <div className="line labels">
        <span>Price (USDT)</span>
        <span>Size ({m.coin})</span>
      </div>
      {rows(asks, 'ask')}
      <div className="line book-mid">
        <b>{price(m.mark)}</b>
        <span>Spread {fmt(m.asks[0].price - m.bids[0].price, 6)}</span>
      </div>
      {rows(bids, 'bid')}
    </section>
  )
}
export function Perps({ p, idx, market: m, onCoin, onInterval, open, save }: Props) {
  const [side, setSide] = useState<Trade['side']>('long')
  const [raw, setRaw] = useState('')
  const [leverage, setLev] = useState(3)
  const [close, setClose] = useState<PaperPosition | null>(null)
  const [err, setErr] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const lev = Math.min(leverage, m.maxLeverage)
  const margin = /^\d{1,8}(\.\d{0,6})?$/.test(raw) ? Number(raw) : 0
  const trade = { side, margin, leverage: lev, coin: m.coin }
  const preview = previewTrade(trade, priceFor(m, side), BUILDER_BPS)
  const choose = (coin: Coin) => {
    onCoin(coin)
    setErr('')
    setNotice('')
    setLev(3)
  }
  const exitMarket = close?.source === 'sample' ? sampleMarket(close.coin, m.interval) : m
  const hasLiveExit = !close || close.source === 'sample' || (m.status === 'live' && m.coin === close.coin)
  const closeQuote =
    close && hasLiveExit
      ? closePosition(close, priceFor(exitMarket, close.side, true), p.available, BUILDER_BPS)
      : null
  const transact = async (pos?: PaperPosition) => {
    setErr('')
    setNotice('')
    setPending(true)
    try {
      const tx = await save((d) => tradePaper(d.profiles[idx], pos ? exitMarket : m, pos ?? trade, pos?.id))
      setNotice((pos ? 'Closed' : 'Opened') + ' paper position · ' + tx.details)
      setRaw('')
      setClose(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Trade failed.')
    } finally {
      setPending(false)
    }
  }
  const sampleMarks = sampleMarket(m.coin, m.interval).marks
  const markFor = (pos: PaperPosition) =>
    pos.source === 'sample' ? sampleMarks[pos.coin] : m.status === 'sample' ? null : m.marks[pos.coin]
  const equity = p.positions.reduce(
    (sum, pos) => sum + pos.margin + pnl(pos, markFor(pos) ?? pos.entry),
    p.available,
  )
  const unpriced = p.positions.some((pos) => markFor(pos) === null)
  return (
    <div className="terminal">
      <section className="line perps-title">
        <div>
          <h1>
            Perps <small>Paper trading</small>
          </h1>
          <span className="source">
            <Token asset="ASTER" size={15} />
            Aster · {short(p.trading)}
          </span>
        </div>
        <div className="funds">
          <div className="stack">
            <small>Account equity</small>
            <b>{unpriced ? 'Unavailable' : usd(equity)}</b>
          </div>
          <button className="weak" onClick={() => open({ type: 'Return' })}>
            <ArrowUpRight size={16} />
            Return
          </button>
          <button className="primary" onClick={() => open({ type: 'Fund' })}>
            <ArrowDownLeft size={16} />
            Fund account
          </button>
        </div>
      </section>
      <section className="panel ticker">
        <PairSelect market={m} coins={COINS} onCoin={choose} />
        <div className="stack">
          <small>Mark price</small>
          <b>${price(m.mark)}</b>
        </div>
        <div className="stack">
          <small>24h change</small>
          <b className={m.change24h >= 0 ? 'pos' : 'neg'}>{signed(m.change24h)}</b>
        </div>
        <div className="stack">
          <small>24h volume</small>
          <b>${fmt(m.volume24h / 1e6, 2)}M</b>
        </div>
        <div className="stack">
          <small>Open interest</small>
          <b>${fmt(m.openInterest / 1e6, 2)}M</b>
        </div>
        <div className="stack">
          <small>Funding rate</small>
          <b>{fmt(m.funding, 6)}%</b>
        </div>
        <Status market={m} />
      </section>
      <div className="trading-grid">
        <section className="panel big-chart">
          <div className="line">
            <CandlestickChart size={18} className="muted" />
            <div className="switch">
              {INTERVALS.map((i) => (
                <button key={i} onClick={() => onInterval(i)} className={i === m.interval ? 'selected' : ''}>
                  {i}
                </button>
              ))}
            </div>
          </div>
          <Chart market={m} />
        </section>
        <Book market={m} />
        <form
          className="panel order"
          onSubmit={(e) => {
            e.preventDefault()
            void transact()
          }}
        >
          <div className="line">
            <h2>Market order</h2>
            <span className="muted">Isolated</span>
          </div>
          <div className="switch">
            {(['long', 'short'] as const).map((s) => (
              <button
                type="button"
                key={s}
                className={s === side ? 'selected ' + s : ''}
                onClick={() => {
                  setSide(s)
                  setErr('')
                }}
              >
                {s === 'long' ? 'Long' : 'Short'}
              </button>
            ))}
          </div>
          <div className="line field-label">
            <label htmlFor="margin">Margin</label>
            <span>{fmt(p.available, 2)} USDC available</span>
          </div>
          <div className="margin">
            <input
              id="margin"
              autoComplete="off"
              inputMode="decimal"
              placeholder="0.00"
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value.replace(/^\./, '0.'))
                setErr('')
              }}
            />
            <span>USDC</span>
          </div>
          <div className="line leverage">
            <label htmlFor="leverage">Leverage</label>
            <div>
              <button
                type="button"
                className="icon"
                disabled={lev <= 1}
                aria-label="Decrease leverage"
                onClick={() => setLev(lev - 1)}
              >
                <Minus size={14} />
              </button>
              <b>{lev}×</b>
              <button
                type="button"
                className="icon"
                aria-label="Increase leverage"
                disabled={lev >= m.maxLeverage}
                onClick={() => setLev(lev + 1)}
              >
                <Plus size={14} />
              </button>
            </div>
          </div>
          <input
            id="leverage"
            type="range"
            min={1}
            max={m.maxLeverage}
            value={lev}
            onChange={(e) => setLev(+e.target.value)}
          />
          <div className="order-details">
            <Row name="Order value">{usd(preview.notional)}</Row>
            <Row name="Est. fill">${price(priceFor(m, side))}</Row>
            <Row name="Exchange fee">{fmt(preview.exchangeFee, 6)} USDC</Row>
            <Row name="Builder · 0.025%">{fmt(preview.builderFee, 6)} USDC</Row>
          </div>
          {err && !close && <p role="alert">{err}</p>}
          <button className={'full ' + side} disabled={pending || m.status === 'stale'}>
            {m.status === 'stale' ? 'Waiting for quotes' : (side === 'long' ? 'Long ' : 'Short ') + m.coin}
          </button>
        </form>
      </div>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="panel positions">
        <h2>
          Positions <small>{p.positions.length}</small>
        </h2>
        {!p.positions.length && <p className="empty">No open positions</p>}
        {p.positions.map((pos) => {
          const mark = markFor(pos)
          const movement = pnl(pos, mark ?? pos.entry)
          return (
            <div className="position" key={pos.id}>
              <button className="id" onClick={() => choose(pos.coin)}>
                <Token asset={pos.coin} size={30} />
                <span className="stack">
                  <b>{pos.coin}-USD</b>
                  <small className={pos.side === 'long' ? 'pos' : 'neg'}>
                    {pos.leverage}× {pos.side}
                  </small>
                </span>
              </button>
              <span className="stack">
                <small>Margin</small>
                {usd(pos.margin)}
              </span>
              <span className="stack">
                <small>Entry</small>
                {price(pos.entry)}
              </span>
              <span className="stack">
                <small>{pos.source === 'sample' ? 'Sample mark' : 'Mark'}</small>
                {mark ? price(mark) : 'Unavailable'}
              </span>
              <span className="stack">
                <small>Gross P&L</small>
                {mark ? (
                  <b className={movement < 0 ? 'neg' : 'pos'}>
                    {movement >= 0 ? '+' : '−'}
                    {usd(Math.abs(movement))}
                  </b>
                ) : (
                  '—'
                )}
              </span>
              <button
                className="weak"
                onClick={() => {
                  if (m.coin !== pos.coin) choose(pos.coin)
                  setErr('')
                  setClose(pos)
                }}
              >
                Close
              </button>
            </div>
          )
        })}
      </section>
      <p className="disclaimer">
        Simulated full fills at the best bid or ask. Builder fees are illustrative. No actual orders, funding
        accrual or liquidation.{' '}
        {m.status === 'sample'
          ? 'Sample prices are shown while the live feed is unavailable.'
          : 'Public market data refreshes about every 10 seconds.'}
      </p>
      {close && (
        <Modal
          title={'Close ' + close.coin + ' position'}
          busy={pending}
          onClose={() => {
            setClose(null)
            setErr('')
          }}
        >
          <div className="summary">
            <Row name="Position">
              {close.leverage}× {close.side}
            </Row>
            <Row name="Margin">{usd(close.margin)}</Row>
            {closeQuote && (
              <>
                <Row name="Exit price">
                  {price(priceFor(exitMarket, close.side, true))} · {exitMarket.status}
                </Row>
                <Row name="Gross P&L">{fmt(closeQuote.pnl, 6)} USDC</Row>
                <Row name="Exchange fee">{fmt(closeQuote.exchangeFee, 6)} USDC</Row>
                <Row name="Builder fee">{fmt(closeQuote.builderFee, 6)} USDC</Row>
                <Row name="Returned to margin">{fmt(closeQuote.available - p.available, 6)} USDC</Row>
              </>
            )}
          </div>
          <p>
            {hasLiveExit
              ? 'Close the full paper position using the current quote.'
              : 'Waiting for a live quote. Check the market data setting in Network.'}
          </p>
          {err && <p role="alert">{err}</p>}
          <button
            className="primary full"
            onClick={() => void transact(close)}
            disabled={pending || !hasLiveExit}
          >
            Confirm close
          </button>
        </Modal>
      )}
    </div>
  )
}
