import { useMemo } from 'react'
import { ShieldCheck, ShieldOff, ArrowUpRight, Combine, ArrowRight } from 'lucide-react'
import { accountKeys, type AccountKeys } from '../privacy/keys'
import { readHistory, type Entry } from '../privacy/journal'
import { isPerpsUnshield } from '../privacy/transactions'
import type { VaultInfo } from '../privacy/release'
import { pretty } from '../privacy/links'
import type { Account } from './identity'
const types = {
  Shield: ['Shielded', 'Public to shielded', ShieldCheck],
  Withdraw: ['Unshielded', 'Shielded to public', ShieldOff],
  Send: ['Sent', 'Shielded payment', ArrowUpRight],
  Merge: ['Combined', 'Shielded notes', Combine],
} as const
export const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
export function useJournal(a: Account, v: VaultInfo | undefined, keys?: AccountKeys): Entry[] {
  return useMemo(
    () =>
      !v
        ? []
        : readHistory(v, keys ?? accountKeys(a.seed, v)).map((entry) => ({
            ...entry,
            forPerps: !!entry.fundingId || isPerpsUnshield(entry, a.owner),
          })),
    [a, v, keys],
  )
}
export function eventLabel(e: Entry) {
  return e.forPerps ? 'Unshielded for perps' : types[e.kind][0]
}
export function eventSource(e: Entry) {
  return e.forPerps ? 'Shielded to funding wallet' : types[e.kind][1]
}
export function EventRow({ e, v }: { e: Entry; v: VaultInfo }) {
  const Icon = types[e.kind][2]
  const positive = e.kind === 'Shield'
  return (
    <>
      <span className={'event-icon ' + (positive ? 'pos' : '')}>
        <Icon size={17} />
      </span>
      <span>
        {eventLabel(e)}
        {!e.forPerps && ' ' + v.asset.symbol}
        <small>
          {time(e.time)} · {e.confirmed ? eventSource(e) : 'Pending verification'}
        </small>
      </span>
      <b className={positive && e.confirmed ? 'pos' : ''}>
        {positive ? '+' : e.kind === 'Merge' ? '' : '−'}
        {pretty(v, BigInt(e.amount))} {v.asset.symbol}
      </b>
    </>
  )
}
export function RecentList({
  entries,
  v,
  hidden = false,
}: {
  entries: Entry[]
  v: VaultInfo
  hidden?: boolean
}) {
  return (
    <section className="one-card recent">
      <div className="one-row">
        <h2>Recent activity</h2>
        <a href="/activity">
          View all <ArrowRight />
        </a>
      </div>
      {hidden ? (
        <p>Balances hidden</p>
      ) : entries.length ? (
        entries.slice(0, 3).map((e) => (
          <a href="/activity" className="event-row" key={e.data}>
            <EventRow e={e} v={v} />
          </a>
        ))
      ) : (
        <p>No recent transfers on this device.</p>
      )}
    </section>
  )
}
