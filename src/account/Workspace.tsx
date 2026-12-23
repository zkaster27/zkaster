import { use, type ComponentType, Suspense, useState, useEffect, type MouseEvent } from 'react'
import { ViewContext, useNavigation } from './navigation'
import { Orbit } from './Orbit'
import mark from './assets/mark.png'
import {
  LayoutDashboard,
  Shield,
  ArrowLeftRight,
  Activity,
  ChartCandlestick,
  CircleUserRound,
  LockKeyhole,
  ChevronDown,
} from 'lucide-react'
import { pages } from './routes'
import { manifest } from '../privacy/bundle'
import { getRelease, type Release, type VaultInfo } from '../privacy/release'
import { readRoute } from '../privacy/links'
import { COINS } from '../markets/market'
import { useWallet, WalletProvider } from '../live/WalletSession'
import type { Account } from './identity'
import type { Funding as Payout } from '../privacy/Privacy'
export { ownerOf } from './identity'

// Hover and navigation share the exact same promise. A warmed screen can
// render synchronously on its first visit, without a Suspense fallback frame.
function screen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | undefined
  let pending: Promise<ComponentType<P>> | undefined
  function warm() {
    pending ??= load().then(
      (component) => {
        ready = component
        return component
      },
      (error) => {
        pending = undefined
        throw error
      },
    )
    return pending
  }
  function Screen(props: P) {
    const Component = ready ?? use(warm())
    return <Component {...props} />
  }
  return Object.assign(Screen, { warm })
}

const Dashboard = screen(() => import('./Home').then((m) => m.Dashboard))
const History = screen(() => import('./History').then((m) => m.History))
const MarketPanel = screen(() => import('../live/MarketPanel').then((m) => m.MarketPanel))
const Profile = screen(() => import('./Devices').then((m) => m.Profile))
const Devices = screen(() => import('./Devices').then((m) => m.Devices))
const WalletView = screen(() => import('../privacy/WalletView').then((m) => m.WalletView))
const Funding = screen(() => import('../live/AsterFunding').then((m) => m.Funding))

const routes: Record<string, Array<{ warm: () => Promise<unknown> }>> = {
  '/app': [Dashboard],
  '/profile': [Profile],
  '/activity': [History],
  '/perps': [MarketPanel, Devices],
  '/fund-perps': [MarketPanel, Devices, Funding],
}
export function preload(path: string) {
  for (const screen of routes[path] ?? [WalletView]) void screen.warm().catch(() => {})
}

function warmLink(event: { target: EventTarget | null }) {
  if (!(event.target instanceof Element)) return
  const path = event.target.closest<HTMLElement>('[data-preload]')?.dataset.preload
  if (path && pages.includes(path)) preload(path)
  const link = event.target.closest('a')
  if (
    link &&
    link.origin === location.origin &&
    pages.includes(link.pathname) &&
    !link.hash &&
    !link.search.includes('external')
  )
    preload(link.pathname)
}

const tabs = [
  ['/app', 'Overview', LayoutDashboard],
  ['/shield', 'Shield', Shield],
  ['/send', 'Payments', ArrowLeftRight],
  ['/perps', 'Perps', ChartCandlestick],
  ['/activity', 'Activity', Activity],
] as const
const errorText = (err: unknown) =>
  err instanceof Error && err.constructor === Error && err.message.length < 145
    ? err.message
    : 'Temporarily unavailable. Try again.'
function Ready({ go }: { go: (path: string) => void }) {
  return (
    <section className="setup-form one-stack">
      <h1>Your account is ready</h1>
      <p>Shield BNB now or add funds later.</p>
      <button className="primary" data-preload="/shield" onClick={() => go('/shield?setup')}>
        Shield BNB
      </button>
      <button className="weak" data-preload="/app" onClick={() => go('/app')}>
        Go to dashboard
      </button>
    </section>
  )
}
export type Settings = {
  minutes: number
  setMinutes: (value: number) => void
  updateBackup: (raw: string) => void
}
function RouteWait({ path }: { path: string }) {
  const board = path === '/app'
  const perps = path === '/fund-perps' || path === '/perps'
  const classes = board ? 'one-board' : perps ? 'one-market' : ''
  return (
    <div className={'one-grid route-wait ' + classes} role="status" aria-label="Loading">
      <div className={'one-card ' + (board ? 'balance-card' : perps ? 'terminal-chart' : '')} />
      <div className={'one-card ' + (board ? 'perps-summary' : '')} />
      {board && (
        <>
          <div className="one-card market-table" />
          <div className="one-card recent" />
        </>
      )}
    </div>
  )
}

function AwaitingVault({ path }: { path: string }) {
  return (
    <section className="one-card one-stack account-form">
      <h1>
        {{ '/send': 'Send', '/receive': 'Receive', '/withdraw': 'Unshield', '/shield': 'Shield' }[path] ??
          'Private balance'}
      </h1>
      <p>Private payments will open once the BNB Smart Chain vault is verified.</p>
      {path === '/receive' && (
        <a className="btn weak" href="/profile?external">
          Receive public BNB
        </a>
      )}
      <a className="link" href="/app">
        Back to overview
      </a>
    </section>
  )
}

function Content({
  a,
  path,
  lock,
  settings,
}: {
  a: Account
  path: string
  lock: () => void
  settings: Settings
}) {
  const [fund, begin] = useState<Payout>()
  const [payout, continueDeposit] = useState<string>()
  const privateFunding =
    import.meta.env.STEALTH_PRIVATE &&
    path === '/fund-perps' &&
    new URLSearchParams(location.search).has('private')
  const [release, set] = useState<Release>(),
    [error, report] = useState(''),
    [reload, reset] = useState(0),
    [token, select] = useState<VaultInfo>()
  const refresh = () => reset((x) => x + 1)
  const v = release?.vaults.find((t) => !t.asset.address)
  const [request, pin] = useState<{ link: string; amount: string }>()
  const { connection, onSignIn } = useWallet()
  useEffect(() => {
    if (
      !import.meta.env.STEALTH_PRIVATE ||
      (path === '/fund-perps' && !privateFunding) ||
      path === '/app' ||
      path === '/perps' ||
      path === '/profile' ||
      path === '/activity'
    )
      return
    const controller = new AbortController()
    report('')
    void getRelease()
      .then(async (r) => {
        const native = r.vaults.find((t) => !t.asset.address)
        if (!native) throw Error('BNB vault unavailable.')
        controller.signal.throwIfAborted()
        if (path === '/private') {
          const route = readRoute(location.hash, r.vaults)
          if (route.kind !== 'pay') throw Error('Open a current payment link.')
          select(route.vault)
          pin({ link: route.link, amount: route.amount })
        }
        set(r)
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(errorText(e))
      })
    return () => controller.abort()
  }, [path, reload, a, privateFunding])
  if (path === '/app') {
    // Overview uses the pinned vault and verifies it during the scan. No relay or fee quote is needed.
    const native = manifest.vaults.find((t) => !t.asset.address)
    return <Dashboard a={a} v={native} />
  }
  if (path === '/activity') {
    const native = manifest.vaults.find((t) => !t.asset.address)
    return <History a={a} v={native} />
  }
  if (path === '/profile') return <Profile a={a} lock={lock} settings={settings} />
  if (path === '/perps')
    return (
      <MarketPanel
        expanded
        workspace={(coin, detail, market) => <Devices market={market} detail={detail} a={a} coin={coin} />}
      />
    )
  if (path === '/fund-perps' && (!privateFunding || payout))
    return (
      <MarketPanel
        expanded
        workspace={(coin, detail) => (
          <>
            <Devices a={a} coin={coin} detail={detail} historyOnly />
            <div className="account-form">
              <Funding
                owner={a.owner}
                account={a}
                payoutId={payout}
                back={new URLSearchParams(location.search).has('return')}
              />
            </div>
          </>
        )}
      />
    )
  if (!import.meta.env.STEALTH_PRIVATE) return <AwaitingVault path={path} />
  if ((!release || !v) && !error) return <RouteWait path={path} />
  if (!release || !v)
    return (
      <section className="one-card one-stack">
        <p role="alert">{error}</p>
        <button onClick={refresh}>Retry</button>
        <a href="/app">Go to dashboard</a>
      </section>
    )
  const asset = token ?? v
  const query = new URLSearchParams(location.search)
  const market = COINS.find((c) => c === query.get('market'))
  const marketQuery = market ? '?market=' + market : ''
  return (
    <>
      {error && (
        <p role="alert">
          {error} <button onClick={refresh}>Try again</button>
        </p>
      )}

      <WalletView
        request={request}
        key={path + asset.deploy + (fund?.id ?? '')}
        v={asset}
        release={release}
        session={a}
        select={select}
        lock={lock}
        fund={fund}
        startFunding={begin}
        unified={{
          minutes: settings.minutes,
          continueDeposit,
          connection,
          onSignIn,
          afterShield:
            path === '/shield' && query.has('fund') && !asset.asset.address
              ? '/fund-perps' + marketQuery
              : undefined,
        }}
      />
    </>
  )
}

type SessionProps = {
  a: Account
  onLock: () => void
  initialSetup: boolean
  minutes: number
  setMinutes: (minutes: number) => void
}
export default function Workspace(props: SessionProps) {
  return (
    <WalletProvider>
      <Unlocked {...props} />
    </WalletProvider>
  )
}
function Unlocked({ a, onLock, initialSetup, minutes, setMinutes }: SessionProps) {
  const { disconnect } = useWallet()
  const [onboarding, showReady] = useState(initialSetup)
  const { path, navigate, views, entry } = useNavigation()
  const lock = () => {
    onLock()
    disconnect(false)
  }
  const page = path.split('?')[0]
  function go(url: string, id?: string) {
    preload(url.split('?')[0])
    showReady(false)
    navigate(url, id)
  }
  useEffect(() => {
    const leave = () => showReady(false)
    window.addEventListener('popstate', leave)
    return () => window.removeEventListener('popstate', leave)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    const reset = () => {
      clearTimeout(timer)
      timer = window.setTimeout(lock, minutes * 60000)
    }
    reset()
    // A layout change can scroll the page without user input.
    for (const name of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
      window.addEventListener(name, reset, { signal: controller.signal, passive: true })
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [a, minutes])
  useEffect(
    () => () => {
      if (a) {
        a.seed.fill(0)
      }
    },
    [a],
  )
  const active =
    page === '/receive' || page === '/private'
      ? '/send'
      : page === '/withdraw'
        ? '/shield'
        : page === '/fund-perps'
          ? '/perps'
          : page
  function follow(e: MouseEvent) {
    const el = e.target instanceof Element ? e.target.closest('a') : null
    if (
      !el ||
      el.target ||
      e.defaultPrevented ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      e.button !== 0 ||
      el.origin !== location.origin ||
      !pages.includes(el.pathname) ||
      el.hash ||
      el.search.includes('external')
    )
      return
    e.preventDefault()
    go(el.pathname + el.search)
  }
  const firstDeposit = import.meta.env.STEALTH_PRIVATE && path === '/shield?setup'
  const setup = onboarding || firstDeposit
  useEffect(() => {
    document.title =
      (setup
        ? 'Account'
        : page === '/profile'
          ? 'My account'
          : (tabs.find(([url]) => url === active)?.[1] ?? 'Account')) + ' · blindside'
  }, [setup, page, active])
  const settings = {
    minutes,
    setMinutes,
    updateBackup: (raw: string) => {
      a.raw = raw
    },
  }
  return (
    <div
      className={'stealth-site one' + (setup ? ' setup' : '')}
      onClick={follow}
      onPointerOver={warmLink}
      onTouchStart={warmLink}
      onFocus={warmLink}
    >
      {!setup && (
        <header className="app-nav container">
          <a href="/app" aria-label="blindside home">
            <img src={mark} alt="" width="36" height="36" />
          </a>
          <nav aria-label="Pages">
            {tabs.map(([url, label, Icon]) => (
              <a key={url} href={url} aria-current={active === url ? 'page' : undefined}>
                <Icon size={17} />
                {label}
              </a>
            ))}
          </nav>
          <div className="account-links">
            <a
              className="one-profile"
              href="/profile"
              aria-current={active === '/profile' ? 'page' : undefined}
            >
              <CircleUserRound size={21} /> My account <ChevronDown size={15} />
            </a>
            <button className="icon" aria-label="Lock account" onClick={lock}>
              <LockKeyhole size={16} />
            </button>
          </div>
        </header>
      )}
      {setup && <Orbit />}
      <main className="container pv-page">
        {onboarding ? (
          <div className="access-card">
            <img className="seat" src={mark} alt="blindside" />
            <Ready go={go} />
          </div>
        ) : (
          <ViewContext.Provider value={views}>
            <Suspense key={entry} fallback={<RouteWait path={page} />}>
              <Content settings={settings} a={a} path={page} lock={lock} />
            </Suspense>
          </ViewContext.Provider>
        )}
      </main>
    </div>
  )
}
