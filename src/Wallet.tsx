import { useState } from 'react'
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Ellipsis,
  Eye,
  EyeOff,
  ListFilter,
  Send,
  Shield,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import {
  ASSETS,
  amount,
  fmt,
  NAMES,
  signed,
  usd,
  short,
  type Asset,
  type Profile,
  type Transaction,
  type EventKind,
} from './ledger'
import { COINS, type Coin, type Interval, type Market } from './markets'
import { eventIcons, eventNames, PairSelect, Status, Token } from './ui'
import { Chart, price } from './Chart'
import type { Open, Page } from './App'

type WalletProps = {
  p: Profile
  market: Market
  onCoin: (c: Coin) => void
  onInterval: (i: Interval) => void
  hidden: boolean
  hide: () => void
  open: Open
  go: (p: Page) => void
}
export function WalletPage({ p, market, onCoin, onInterval, hidden, hide, open, go }: WalletProps) {
  const [sort, setSort] = useState<'default' | 'value' | 'name'>('default')
  const [filter, setFilter] = useState(false)
  const marks = { ...market.marks, USDC: 1 }
  const changes = { ...market.changes, USDC: 0 }
  const value = (a: Asset) => Number(amount(p.notes[a].amount, a)) * marks[a]
  const total = ASSETS.reduce((s, a) => s + value(a), 0)
  const prev = ASSETS.reduce((s, a) => s + value(a) / (1 + changes[a] / 100), 0)
  const delta = total - prev,
    percent = prev ? (delta / prev) * 100 : 0
  const Trend = delta >= 0 ? TrendingUp : TrendingDown
  const ordered = [...ASSETS].sort((a, b) =>
    sort === 'name' ? a.localeCompare(b) : sort === 'value' ? value(b) - value(a) : 0,
  )
  const balance = usd(total).split('.')
  return (
    <>
      <section className="hero">
        <h1>
          Private balance{' '}
          <button className="icon" onClick={hide} aria-label={hidden ? 'Show balances' : 'Hide balances'}>
            {hidden ? <EyeOff /> : <Eye />}
          </button>
        </h1>
        <div className="total">
          {hidden ? (
            '••••••'
          ) : (
            <>
              {balance[0]}
              <span>.{balance[1]}</span>
            </>
          )}
        </div>
        <div className="delta">
          {hidden ? (
            <span>Balances hidden</span>
          ) : (
            <>
              <b className={delta >= 0 ? 'pos' : 'neg'}>
                <Trend size={16} />
                {delta < 0 ? '−' : '+'}
                {usd(Math.abs(delta))} ({fmt(Math.abs(percent), 2, 2)}%)
              </b>
              <span>24h</span>
            </>
          )}
          <button
            className="icon small"
            aria-label="About the balance"
            onClick={() => open({ type: 'about' })}
          >
            <CircleHelp size={14} />
          </button>
        </div>
        <div className="actions">
          <button className="primary" onClick={() => open({ type: 'Shield' })}>
            <Shield />
            Shield
          </button>
          <button onClick={() => open({ type: 'Send' })}>
            <Send />
            Send
          </button>
          <button onClick={() => open({ type: 'Receive' })}>
            <ArrowDownLeft />
            Receive
          </button>
          <button onClick={() => open({ type: 'Withdraw' })}>
            <ArrowUpRight />
            Withdraw
          </button>
        </div>
      </section>
      <div className="home-grid">
        <section className="panel assets">
          <div className="line panel-title">
            <h2>
              Shielded assets <small>{ASSETS.length}</small>
            </h2>
            <div className="anchor">
              <button className="icon" aria-label="Sort assets" onClick={() => setFilter(!filter)}>
                <ListFilter size={19} />
              </button>
              {filter && (
                <>
                  <div className="outside" onClick={() => setFilter(false)} />
                  <div className="menu">
                    {(['default', 'value', 'name'] as const).map((s, i) => (
                      <button
                        key={s}
                        onClick={() => {
                          setSort(s)
                          setFilter(false)
                        }}
                      >
                        {['Default order', 'Highest value', 'Token name'][i]}
                        {sort === s && <Check size={14} />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="asset-grid labels">
            <span>Asset</span>
            <span>Price</span>
            <span>24h change</span>
            <span>Balance</span>
          </div>
          {ordered.map((a) => (
            <button
              key={a}
              className="asset-grid asset-row"
              onClick={() => open({ type: 'asset', asset: a })}
            >
              <span className="id">
                <Token asset={a} size={37} />
                <span className="stack">
                  <b>{a}</b>
                  <small>{NAMES[a]}</small>
                </span>
              </span>
              <span>{usd(marks[a])}</span>
              <span className={changes[a] === 0 ? 'muted' : changes[a] > 0 ? 'pos' : 'neg'}>
                {changes[a] === 0 ? '0.00%' : signed(changes[a])}
              </span>
              <span className="stack">
                <b>{hidden ? '••••' : usd(value(a))}</b>
                <small>{hidden ? '••••' : fmt(Number(amount(p.notes[a].amount, a)), 6) + ' ' + a}</small>
              </span>
              <Ellipsis size={18} />
            </button>
          ))}
        </section>
        <section className="panel mini-perps">
          <div className="line">
            <h2>Perps</h2>
            <div className="source">
              <Status market={market} />
              <span className="split" />
              <Token asset="ASTER" size={16} />
              Aster
            </div>
          </div>
          <div className="line mini-info">
            <PairSelect market={market} onCoin={onCoin} coins={COINS} />
            <label className="interval">
              {market.interval}
              <ChevronDown size={14} />
              <select
                aria-label="Chart interval"
                value={market.interval}
                onChange={(e) => onInterval(e.target.value as Interval)}
              >
                {['5m', '15m', '1h', '4h', '1d'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="mini-price">
            ${price(market.mark)}{' '}
            <span className={market.change24h >= 0 ? 'pos' : 'neg'}>{signed(market.change24h)}</span>
          </div>
          <Chart market={market} compact />
          <div className="mini-actions">
            <button onClick={() => open({ type: 'Fund' })}>Fund account</button>
            <button className="primary" onClick={() => go('perps')}>
              Trade perps <ArrowUpRight size={17} />
            </button>
          </div>
        </section>
      </div>
      <History {...{ p, hidden, open, go }} compact />
    </>
  )
}

const groups: Record<string, EventKind[]> = {
  All: [],
  Payments: ['Send', 'Receive'],
  Wallet: ['Shield', 'Withdraw'],
  Perps: ['Fund', 'Return', 'Open', 'Close'],
}
export function History({
  p,
  hidden,
  open,
  go,
  compact = false,
}: Pick<WalletProps, 'p' | 'hidden' | 'open' | 'go'> & { compact?: boolean }) {
  const [filter, setFilter] = useState('All')
  const [query, setQuery] = useState('')
  const filtered = p.history.filter(
    (tx) =>
      (filter === 'All' || groups[filter].includes(tx.kind)) &&
      (tx.asset + ' ' + tx.recipient + ' ' + eventNames[tx.kind] + ' ' + tx.details)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const rows = compact ? filtered.slice(0, 3) : filtered
  return (
    <section className="panel activity">
      <div className="line panel-title">
        <h2>{compact ? 'Recent activity' : 'Activity'}</h2>
        {compact ? (
          <button className="link" onClick={() => go('activity')}>
            View all <ArrowRight size={15} />
          </button>
        ) : (
          <button className="weak" onClick={() => go('verify')}>
            Verify receipt
          </button>
        )}
      </div>
      {!compact && (
        <div className="history-filter">
          <div className="switch">
            {Object.keys(groups).map((key) => (
              <button key={key} className={filter === key ? 'selected' : ''} onClick={() => setFilter(key)}>
                {key}
              </button>
            ))}
          </div>
          <input
            placeholder="Search activity"
            aria-label="Search activity"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {!rows.length && <p className="empty">No matching activity.</p>}
      {rows.map((tx: Transaction) => {
        const Icon = eventIcons[tx.kind]
        const direction = ['Shield', 'Receive', 'Return'].includes(tx.kind)
          ? '+'
          : ['Send', 'Withdraw', 'Fund'].includes(tx.kind)
            ? '−'
            : ''
        return (
          <button key={tx.id} className="history-row" onClick={() => open({ type: 'detail', tx })}>
            <span className="id">
              <span className="activity-icon">
                <Icon size={18} />
              </span>
              <span className="stack">
                <b>{eventNames[tx.kind]}</b>
                <small>
                  {new Date(tx.time).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </small>
              </span>
            </span>
            <span className="history-meta">
              {hidden ? '••••' : tx.recipient ? short(tx.recipient) : tx.details}
            </span>
            <span className={direction === '+' ? 'pos' : ''}>
              {hidden ? '••••' : direction + fmt(Number(amount(tx.units, tx.asset)), 6) + ' ' + tx.asset}
            </span>
            {tx.receipt ? (
              <span className="receipt-label">Receipt</span>
            ) : (
              <span className="muted">Demo</span>
            )}
            <ChevronRight size={16} />
          </button>
        )
      })}
    </section>
  )
}
