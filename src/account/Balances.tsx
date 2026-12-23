import { formatEther } from 'viem'
import { Shield, Globe } from 'lucide-react'
import { usePrices } from '../live/overview-feed'
import { usd, units } from './Home'
import { quantity, pretty } from '../privacy/links'
import { exitValue } from '../privacy/transactions'
import type { VaultInfo } from '../privacy/release'

type Action = 'Send' | 'Receive' | 'Shield' | 'Withdraw' | 'Merge' | 'Fund perps'
export function entered(v: VaultInfo, raw: string) {
  try {
    return quantity(v, raw)
  } catch {
    return undefined
  }
}
export function Balances({
  v,
  tab,
  amount,
  pub,
  privateTotal,
  ownPayout,
}: {
  v: VaultInfo
  tab: Action
  amount: string
  pub?: bigint
  privateTotal?: bigint
  ownPayout: boolean
}) {
  const price = usePrices(!v.asset.address).data?.BNB.mark
  const fmt = (x?: bigint) =>
    !v.asset.address ? units(x) : x === undefined ? '—' : pretty(v, x) + ' ' + v.asset.symbol
  const n = entered(v, amount)
  const deposit = tab === 'Shield' && n !== undefined && pub !== undefined && n <= pub
  const payout = tab === 'Withdraw' && n !== undefined && privateTotal !== undefined && n <= privateTotal
  const projected = !!(deposit || payout)
  const shielded =
    privateTotal === undefined
      ? undefined
      : deposit
        ? privateTotal + n
        : payout
          ? privateTotal - n
          : privateTotal
  const wallet =
    pub === undefined ? undefined : deposit ? pub - n : payout && ownPayout ? pub + exitValue(v, n).net : pub
  const total = shielded === undefined ? undefined : shielded + (wallet ?? 0n)
  return (
    <section className="one-card projected one-stack">
      <div>
        <span>
          {projected
            ? deposit
              ? 'Balances after shielding'
              : 'Balances after unshielding'
            : wallet === undefined
              ? 'Shielded balance'
              : 'Total balance'}
        </span>
        <div className="one-row">
          <strong className="one-total">{fmt(total)}</strong>
          {total !== undefined && price && <span>≈ {usd(Number(formatEther(total)) * price)}</span>}
        </div>
      </div>
      <div className="split-values">
        <div>
          <span>
            <Shield />
            Shielded
          </span>
          <b>{fmt(shielded)}</b>
          {projected && <small>Now: {fmt(privateTotal)}</small>}
        </div>
        {!v.asset.address && (
          <div>
            <span>
              <Globe />
              Public
            </span>
            <b>{fmt(wallet)}</b>
            {projected && <small>Now: {fmt(pub)}</small>}
          </div>
        )}
      </div>
      {tab === 'Receive' && <span>Incoming payments go directly to your shielded balance.</span>}
      {tab === 'Send' && privateTotal !== undefined && n !== undefined && n <= privateTotal && (
        <span>After sending: {fmt(privateTotal - n)} shielded</span>
      )}
    </section>
  )
}
