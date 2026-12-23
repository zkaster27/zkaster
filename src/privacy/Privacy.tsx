import { useEffect, useRef, useState } from 'react'
import { RefreshCw, ShieldAlert } from 'lucide-react'
import { getRelease, type Release, type VaultInfo } from './release'
import { readRoute, pretty } from './links'
import { resolveFunding } from './funding'
import { Access } from './Access'
import { VerifyReceipt } from './Receipt'
import { WalletView } from './WalletView'
import { manifest } from './bundle'
import './privacy.css'

export type Funding = Awaited<ReturnType<typeof resolveFunding>> & { id: string }
export type Request = { link: string; amount: string }
type Context = { release: Release; vault: VaultInfo; request?: Request; fund?: Funding }
async function load(hash: string) {
  const release = await getRelease()
  if (!release.vaults.length) throw Error('There are no verified private vaults available.')
  const route = readRoute(hash, release.vaults)
  if (route.kind === 'receipt') return route
  if (route.kind === 'fund') {
    const details = await resolveFunding(route.id)
    const vault = release.vaults.find(
      (v) => !v.asset.address && v.address.toLowerCase() === details.vault.toLowerCase(),
    )
    if (
      !vault ||
      details.net <= 0n ||
      !Number.isSafeInteger(details.expiresAt) ||
      Date.now() >= details.expiresAt
    )
      throw Error('This funding request cannot be verified.')
    return {
      kind: 'wallet',
      context: { release, vault, fund: { ...details, id: route.id } } as Context,
    } as const
  }
  const context: Context =
    route.kind === 'pay'
      ? { release, vault: route.vault, request: { link: route.link, amount: route.amount } }
      : {
          release,
          vault:
            (location.pathname === '/fund-perps' && release.vaults.find((v) => !v.asset.address)) ||
            release.vaults[0],
        }
  return { kind: 'wallet', context } as const
}
type Loaded = Awaited<ReturnType<typeof load>>
type Session = { seed: Uint8Array; raw: string }
function SessionView({ context }: { context: Context }) {
  const [session, open] = useState<Session>()
  const secret = useRef<Uint8Array | undefined>(undefined)
  const [vault, select] = useState(context.vault)
  const [localFunding, begin] = useState<Funding>()
  function lock() {
    secret.current?.fill(0)
    secret.current = undefined
    open(undefined)
  }
  useEffect(() => {
    let timeout: number
    const reset = () => {
      window.clearTimeout(timeout)
      timeout = window.setTimeout(lock, 10 * 60000)
    }
    const activity = ['pointerdown', 'keydown', 'scroll'] as const
    activity.forEach((name) => window.addEventListener(name, reset))
    window.addEventListener('pagehide', lock)
    reset()
    return () => {
      window.clearTimeout(timeout)
      activity.forEach((name) => window.removeEventListener(name, reset))
      window.removeEventListener('pagehide', lock)
      secret.current?.fill(0)
    }
  }, [])
  const { release, request } = context
  const fund = context.fund ?? localFunding
  function startFunding(next: Funding) {
    if (!secret.current || next.vault.toLowerCase() !== vault.address.toLowerCase() || fund || request) return
    history.pushState(null, '', '/private#fund=' + next.id)
    begin(next)
  }
  const hint = request
    ? 'Payment request · ' +
      (request.amount ? request.amount + ' ' : '') +
      vault.asset.symbol +
      ' · Review the recipient after unlocking.'
    : fund
      ? 'Funding request · ' + pretty(vault, fund.net) + ' BNB · Review the public payout after unlocking.'
      : undefined
  if (!session)
    return (
      <Access
        hint={hint}
        unlock={(seed, raw) => {
          secret.current = seed
          open({ seed, raw })
        }}
      />
    )
  return (
    <WalletView
      key={vault.deploy + (fund?.id ?? '')}
      {...{ release, request, fund, v: vault, session, select, lock, startFunding }}
    />
  )
}
function Page({ hash }: { hash: string }) {
  const [attempt, retry] = useState(0)
  const [status, set] = useState<Loaded | 'loading' | 'error'>('loading')
  useEffect(() => {
    let live = true
    set('loading')
    load(hash)
      .then((data) => {
        if (live) set(data)
      })
      .catch(() => {
        if (live) set('error')
      })
    return () => {
      live = false
    }
  }, [attempt, hash])
  if (status === 'loading')
    return (
      <p className="pv-status" role="status">
        Checking vault availability…
      </p>
    )
  if (status === 'error')
    return (
      <section className="pv-card pv-stack pv-receipt">
        <h1>
          <ShieldAlert />
          {hash ? 'Unable to verify this link' : 'Private wallet unavailable'}
        </h1>
        <p role="alert">
          {hash
            ? 'The link may have expired or the vault could not be verified. Check the source before using a new link.'
            : 'No verified vault is available. Deposits and transfers are disabled.'}
        </p>
        <div className="pv-buttons">
          <button className="weak" onClick={() => retry((n) => n + 1)}>
            <RefreshCw size={16} />
            Try again
          </button>
          <a href={hash ? '/private' : '/app'} className="link">
            {hash ? 'Open private wallet' : 'Back to wallet'}
          </a>
        </div>
      </section>
    )
  if (status.kind === 'receipt') return <VerifyReceipt v={status.vault} receipt={status.receipt} />
  return <SessionView context={status.context} />
}

export default function Privacy() {
  const [{ hash, revision }, route] = useState({ hash: location.hash, revision: 0 })
  useEffect(() => {
    const update = () => route((prev) => ({ hash: location.hash, revision: prev.revision + 1 }))
    window.addEventListener('hashchange', update)
    window.addEventListener('popstate', update)
    return () => {
      window.removeEventListener('hashchange', update)
      window.removeEventListener('popstate', update)
    }
  }, [])
  return (
    <main className="container pv-page">
      {manifest.setup === 'single-machine' && (
        <p className="pv-notice" role="note">
          One machine generated the proof setup. If its setup secrets were exposed, funds could be stolen.
        </p>
      )}
      <Page key={revision} hash={hash} />
    </main>
  )
}
