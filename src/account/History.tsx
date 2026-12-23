import { useEffect, useState } from 'react'
import { ArrowRight, ArrowUpRight, Calendar, CheckCircle, ChevronRight, Monitor, X } from 'lucide-react'
import { useJournal, time, eventLabel, eventSource, EventRow } from './Recent'
import type { Entry } from '../privacy/journal'
import { useView } from './navigation'
import type { VaultInfo } from '../privacy/release'
import { pretty, privateAddress, receiptLink } from '../privacy/links'
import { CopyButton } from '../ui'
import { sessions, tradingProvider, type Account, type SessionInfo } from './identity'
import { deposits } from '../live/aster-deposit'
import { DepositDetails } from '../live/DepositDetails'
import { loadAccount, type TradingSnapshot } from '../live/account'
import { Orbit } from './Orbit'
import mark from './assets/mark.png'

export function History({ a, v }: { a: Account; v?: VaultInfo }) {
  const entries = useJournal(a, v)
  const [filter, choose] = useView('filter', 'All activity')
  const [today, setToday] = useView('today', false)
  const [selected, inspect] = useState<Entry | undefined>(entries[0])
  const [share, sharing] = useState(false)
  const [devices, showDevices] = useState<SessionInfo[]>()
  const [failed, fail] = useState(false)
  const [fills, setFills] = useState<TradingSnapshot['fills'] | null>()
  useEffect(() => {
    if (filter !== 'Perps') return
    const controller = new AbortController()
    void tradingProvider(a)
      .then((provider) =>
        loadAccount(
          a.owner,
          'BNB',
          AbortSignal.any([controller.signal, a.signal, AbortSignal.timeout(9000)]),
          provider,
        ),
      )
      .then((s) => {
        if (!controller.signal.aborted) setFills(s.fills ?? null)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFills(null)
      })
    return () => controller.abort()
  }, [filter, a])
  useEffect(() => {
    if (filter !== 'Security') return
    let live = true
    void sessions(a)
      .then((items) => {
        if (live) showDevices(items)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [a, filter])
  const matches = (t: number) => !today || new Date(t).toDateString() === new Date().toDateString()
  const visible = entries.filter(
    (e) =>
      matches(e.time) &&
      (filter === 'All activity' ||
        (filter === 'Payments' && e.kind === 'Send') ||
        (filter === 'Perps' && e.forPerps) ||
        (filter === 'Shield' && e.kind !== 'Send')),
  )
  const swaps = filter === 'Perps' || filter === 'All activity'
  const rows = [
    ...(filter === 'Perps' ? (fills ?? []) : [])
      .filter((f) => matches(f.time))
      .map((f, i) => ({
        time: f.time,
        node: (
          <a className="event-row" key={'fill' + i} href="/perps">
            <span className="event-icon">
              <ArrowUpRight />
            </span>
            <span>
              {f.side} {f.coin}
              <small>
                {time(f.time)} · Trade at ${f.price}
              </small>
            </span>
            <b>
              {f.size} {f.coin}
            </b>
            <ChevronRight size={16} />
          </a>
        ),
      })),
    ...(v
      ? visible.map((e) => ({
          time: e.time,
          node: (
            <button
              key={e.data}
              className="event-row"
              aria-label={
                'Details · ' +
                eventLabel(e) +
                ' ' +
                pretty(v, BigInt(e.amount)) +
                ' ' +
                v.asset.symbol +
                ' · ' +
                time(e.time)
              }
              aria-pressed={e === selected}
              onClick={() => {
                inspect(e)
                if (matchMedia('(max-width:920px)').matches)
                  requestAnimationFrame(() => document.querySelector('.activity-detail')?.scrollIntoView())
              }}
            >
              <EventRow e={e} v={v} />
              <ChevronRight size={16} />
            </button>
          ),
        }))
      : []),
    ...(swaps ? deposits(a.owner) : [])
      .filter((t) => matches(t.at))
      .map((t) => ({
        time: t.at,
        node: <DepositDetails key={t.hash} item={t} />,
      })),
  ].sort((x, y) => y.time - x.time)
  const item = selected && visible.includes(selected) ? selected : undefined
  const address = v && item?.disclosure ? privateAddress(v, item.disclosure.recipient) : undefined
  const url =
    v && item?.confirmed && item.disclosure && item.hash
      ? receiptLink(v, { ...item.disclosure, tx: item.hash })
      : undefined
  const amount = v && item ? pretty(v, BigInt(item.amount)) + ' ' + v.asset.symbol : ''
  if (share && url && address)
    return (
      <div className="receipt-screen">
        <Orbit />
        <section className="one-card one-stack receipt-card">
          <div className="one-row">
            <h1>Share receipt</h1>
            <button className="icon" aria-label="Close receipt" onClick={() => sharing(false)}>
              <X />
            </button>
          </div>
          <div className="receipt-slip">
            <img src={mark} className="seat" alt="blindside" />
            Amount<strong className="one-total">{amount}</strong>
            <div>
              Recipient<code>{address}</code>
            </div>
          </div>
          <p>Anyone with the link can see the recipient, amount and public transaction.</p>
          <CopyButton text={url} label="Copy receipt link" className="primary" />
          <button className="link" onClick={() => sharing(false)}>
            Back to activity
          </button>
        </section>
      </div>
    )
  return (
    <div className="one-grid activity-grid">
      <section className="one-card ledger">
        <div className="one-row">
          <h1>Activity</h1>
          <button className="weak" aria-pressed={today} onClick={() => setToday(!today)}>
            <Calendar size={16} />
            Today
          </button>
        </div>
        <div className="one-filters">
          {(v
            ? ['All activity', 'Payments', 'Shield', 'Perps', 'Security']
            : ['All activity', 'Perps', 'Security']
          ).map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => {
                choose(f)
                inspect(undefined)
              }}
            >
              {f}
            </button>
          ))}
        </div>
        {filter === 'Perps' && fills === null && (
          <p>BNB fills unavailable. Enable trading on the Perps page to view your account.</p>
        )}
        {filter === 'Security' ? (
          <>
            <p>Current trading access</p>
            {failed ? (
              <p role="alert">Unable to check devices.</p>
            ) : devices?.length === 0 ? (
              <p>No trading key on this device.</p>
            ) : devices ? (
              devices.map((d) => (
                <a href="/profile?sessions" className="event-row" key={d.address}>
                  <Monitor />
                  {d.local ? 'This device' : d.name}
                  <b>Trading only</b>
                  <ChevronRight />
                </a>
              ))
            ) : (
              <p>Checking devices…</p>
            )}
          </>
        ) : rows.length ? (
          rows.map((r) => r.node)
        ) : (
          <p>No matching transfers on this device.</p>
        )}
      </section>
      {item ? (
        <aside className="one-card one-stack activity-detail">
          <div className="one-row">
            <h2>{item.kind === 'Send' ? 'Payment' : 'Transfer'} details</h2>
            <button className="icon" aria-label="Close ×" onClick={() => inspect(undefined)}>
              <X />
            </button>
          </div>
          <span className="event-icon">
            <ArrowUpRight />
          </span>
          <strong className="one-total">{amount}</strong>
          <span className={item.confirmed ? 'pos' : ''}>
            {item.confirmed ? (
              <>
                <CheckCircle size={16} /> Confirmed
              </>
            ) : (
              'Pending verification'
            )}
          </span>
          {address && (
            <div>
              Recipient<code>{address}</code>
            </div>
          )}
          <div className="one-row">
            Source <b>{eventSource(item)}</b>
          </div>
          <div className="one-row">
            Date <b>{new Date(item.time).toLocaleString()}</b>
          </div>
          {item.hash && (
            <details>
              <summary>Transaction</summary>
              <code>{item.hash}</code>
            </details>
          )}
          {url && (
            <>
              <p>Sharing discloses the recipient, amount and public transaction.</p>
              <button
                className="primary"
                onClick={() => {
                  sharing(true)
                  window.scrollTo(0, 0)
                }}
              >
                View receipt <ArrowRight />
              </button>
              <CopyButton className="link" text={url} label="Copy receipt link" />
            </>
          )}
        </aside>
      ) : (
        <aside className="one-card one-stack">
          <h2>{filter === 'Security' ? 'Trading sessions' : 'Transfer details'}</h2>
          {filter === 'Security' ? (
            <a className="btn weak" href="/profile?sessions">
              Manage devices
            </a>
          ) : (
            <p>Select a transfer to see its details.</p>
          )}
        </aside>
      )}
    </div>
  )
}
