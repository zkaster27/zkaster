import { Brand } from '../Brand'
import { lazy, Suspense, useEffect, useState, type MouseEvent } from 'react'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  ChartCandlestick,
  CircleUserRound,
  LayoutGrid,
  Shield,
} from 'lucide-react'
import { WalletButton, WalletProvider, useWallet } from './WalletSession'
import { actions } from './WalletHome'
import './site.css'

const Dashboard = lazy(() => import('./Dashboard'))
const Profile = lazy(() => import('./Profile'))
const PrivateWallet = import.meta.env.STEALTH_PRIVATE
  ? lazy(() => import('../privacy/Privacy'))
  : lazy(() => import('./WalletSetup'))
const Funding = lazy(() => import('./AsterFunding'))

const Verify = lazy(() => import('./Verify'))
const Market = lazy(() => import('./MarketPanel').then((m) => ({ default: m.MarketPanel })))

const links = [
  ['/app', 'Overview', LayoutGrid],
  ['/shield', 'Shield', Shield],
  ['/send', 'Send', ArrowUpRight],
  ['/receive', 'Receive', ArrowDownLeft],
  ['/perps', 'Perps', ChartCandlestick],
  ['/activity', 'Activity', Activity],
  ['/profile', 'My Profile', CircleUserRound],
] as const
const isFunding = (p: string) => p === '/activity' || p === '/funding'
const canonical = (p: string) => (p === '/wallet' ? '/profile' : p)
const privatePath = (path: string) => path === '/private' || actions.some(([url]) => url === path)
const paths = new Set<string>([
  ...links.map(([url]) => url),
  '/verify',
  '/funding',
  '/settlement',
  '/withdraw',
  '/fund-perps',
  '/private',
])

// A fragment may carry a private payout reference. Never repurpose it for skip navigation.
function focusContent(scroll = true) {
  const main = document.querySelector('main')
  if (!main) return
  main.tabIndex = -1
  main.focus({ preventScroll: true })
  if (scroll) main.scrollIntoView({ block: 'start' })
}
function AppShell({ retired }: { retired: boolean }) {
  const [current, navigate] = useState(() => canonical(location.pathname))
  useEffect(() => {
    if (location.pathname === '/wallet')
      history.replaceState(history.state, '', '/profile' + location.search + location.hash)
  }, [])
  const { resetId, logoutId } = useWallet()
  function change(next: string) {
    const url = new URL(next, location.href)
    const page = canonical(url.pathname)
    if (page === current && !url.search && !url.hash && !location.search && !location.hash) {
      window.scrollTo(0, 0)
      focusContent(false)
      return
    }
    history.pushState(null, '', url)
    navigate(page)
    window.scrollTo(0, 0)
    requestAnimationFrame(() => {
      if (!url.hash) focusContent(false)
    })
  }
  function follow(event: MouseEvent<HTMLDivElement>) {
    if (
      retired ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof Element)
    )
      return
    const link = event.target.closest('a[href]')
    if (
      !(link instanceof HTMLAnchorElement) ||
      link.target ||
      link.hasAttribute('download') ||
      link.origin !== location.origin ||
      !paths.has(link.pathname) ||
      link.getAttribute('href')?.startsWith('#')
    )
      return
    // Keep legacy payment links and all private wallet fragments on their
    // original document-level validation path, including a return from the vault.
    if (
      (link.pathname === '/verify' && (link.search || link.hash)) ||
      (import.meta.env.STEALTH_PRIVATE && (privatePath(link.pathname) || privatePath(current))) ||
      (link.hash && link.hash !== '#trade')
    )
      return
    if (privatePath(current) && location.hash) return
    if (canonical(link.pathname) === current && (link.search || link.hash)) return
    event.preventDefault()
    change(link.href)
  }
  useEffect(() => {
    const update = () => {
      if (location.pathname === '/verify' && (location.hash || location.search)) {
        location.reload()
        return
      }
      navigate(canonical(location.pathname))
    }
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])
  useEffect(() => {
    const section =
      links.find(([url]) => url === current)?.[1] ??
      actions.find(([url]) => url === current)?.[1] ??
      (
        { '/private': 'Private wallet', '/funding': 'Funding', '/settlement': 'Fund Aster' } as Record<
          string,
          string
        >
      )[current]
    document.title = (retired ? 'Expired link' : (section ?? 'Verify payment')) + ' · blindside'
  }, [current, retired])
  return (
    <div className="stealth-site" onClick={follow}>
      <button type="button" className="site-skip" onClick={() => focusContent()}>
        Skip to content
      </button>
      <header className="topbar site-header">
        <div className="container header-inner">
          <a className="wordmark" href="/app" aria-label="blindside home">
            <Brand />
          </a>
          <nav aria-label="Pages" data-count={links.length}>
            {links.map(([url, label, Icon]) => (
              <a key={url} href={url} aria-current={current === url ? 'page' : undefined}>
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
              </a>
            ))}
          </nav>
          <WalletButton path={current} />
        </div>
      </header>
      <Suspense
        fallback={
          <main className="container">
            <p role="status">Loading…</p>
          </main>
        }
      >
        {retired ? (
          <main className="container">
            <section className="panel site-expired">
              <h1>Link expired</h1>
              <p>This link can no longer send funds or verify a payment.</p>
              <a className="btn" href="/app">
                Back to overview
              </a>
            </section>
          </main>
        ) : current === '/app' ? (
          <Dashboard />
        ) : current === '/profile' ? (
          <Profile />
        ) : privatePath(current) ? (
          <PrivateWallet key={current + ':' + logoutId} />
        ) : current === '/settlement' ? (
          <Funding />
        ) : isFunding(current) ? (
          <Funding key={resetId} activity={current === '/activity'} />
        ) : current === '/perps' ? (
          <main className="container">
            <h1 className="site-sr">Aster perpetuals</h1>
            <Market key={logoutId} expanded />
          </main>
        ) : current === '/verify' ? (
          <Verify />
        ) : (
          <main className="container">
            <h1>Page unavailable</h1>
            <a className="btn" href="/app">
              Back to overview
            </a>
          </main>
        )}
      </Suspense>
    </div>
  )
}

export default function Site({ retired }: { retired: boolean }) {
  return (
    <WalletProvider>
      <AppShell retired={retired} />
    </WalletProvider>
  )
}
