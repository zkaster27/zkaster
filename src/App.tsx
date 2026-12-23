import { Brand } from './Brand'
import { useEffect, useState, useRef } from 'react'
import {
  ArrowLeftRight,
  ArrowUpRight,
  BadgeCheck,
  BookOpen,
  CandlestickChart,
  Check,
  ChevronDown,
  CircleHelp,
  Flame,
  History as HistoryIcon,
  Menu,
  RotateCcw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react'
import {
  amount,
  ASSETS,
  fmt,
  newVault,
  NAMES,
  readPayment,
  short,
  type Action,
  type Asset,
  type Payment,
  type Transaction,
  type Vault,
} from './ledger'
import { commitVault, loadVault } from './storage'
import { useMarket, type Coin, type Interval } from './markets'
import { CopyButton, Modal, NetworkIcon, Row, Token } from './ui'
import { WalletPage, History } from './Wallet'
import { MovementForm, Receive, Detail, Verify } from './Payments'
import { Perps } from './Perps'

const pages = { wallet: Wallet, perps: CandlestickChart, activity: HistoryIcon, verify: BadgeCheck }
export type Page = keyof typeof pages
export type Popup =
  | { type: Action; asset?: Asset; request?: Payment }
  | { type: 'Receive' | 'asset'; asset?: Asset }
  | { type: 'detail'; tx: Transaction }
  | { type: 'about' | 'token' | 'account' | 'network' | 'reset' | 'invalid' }
export type Open = (value: Popup) => void
export type Save = (fn: (draft: Vault) => Promise<Transaction> | Transaction) => Promise<Transaction>

function readRoute() {
  const path = location.pathname.slice(1)
  return Object.hasOwn(pages, path) ? (path as Page) : 'wallet'
}

export default function App() {
  const [page, setPage] = useState(readRoute)
  const [route, setRoute] = useState(location.href)
  const [popup, setPopup] = useState<Popup | null>(null)
  const open: Open = setPopup
  const [vault, setVault] = useState<Vault>()
  const [error, setError] = useState('')
  const [idx, setIdx] = useState(sessionStorage.getItem('stealth-slot') === '1' ? 1 : 0)
  const [hidden, setHidden] = useState(localStorage.getItem('amounts') === 'hidden')
  const [coin, onCoin] = useState<Coin>('BNB')
  const [interval, onInterval] = useState<Interval>('1h')
  const [menu, toggleMenu] = useState(false)
  const [online, setOnline] = useState(localStorage.getItem('stealth-feed') !== 'off')
  const market = useMarket(coin, interval, online && (page === 'wallet' || page === 'perps'))
  const lock = useRef(false)
  const noWallet = page === 'verify'

  useEffect(() => {
    if (!vault && !noWallet)
      loadVault()
        .then(setVault)
        .catch(() =>
          setError(
            'blindside needs local storage and Web Crypto. Use localhost in a browser with site data enabled.',
          ),
        )
  }, [vault, noWallet])
  // Other local tabs can complete requests while this wallet is in the background.
  useEffect(() => {
    if (noWallet || popup || !vault) return
    let active = true
    function sync() {
      if (document.hidden || lock.current) return
      loadVault()
        .then((updated) => {
          if (active && !lock.current && updated.revision !== vault?.revision) setVault(updated)
        })
        .catch(() => setError('Unable to refresh local storage.'))
    }
    window.addEventListener('focus', sync)
    return () => {
      active = false
      window.removeEventListener('focus', sync)
    }
  }, [vault, noWallet, popup])
  useEffect(() => {
    const update = () => {
      setPage(readRoute())
      setPopup(null)
      setRoute(location.href)
      toggleMenu(false)
    }
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])
  useEffect(() => {
    document.title = page[0].toUpperCase() + page.slice(1) + ' · blindside'
    if (location.pathname === '/pay') {
      try {
        open({ type: 'Send', request: readPayment(route) })
      } catch {
        open({ type: 'invalid' })
      }
    }
  }, [route, page])
  const go = (p: Page) => {
    const path = p === 'wallet' ? '/' : '/' + p
    history.pushState(null, '', path)
    setRoute(location.href)
    setPage(p)
    setPopup(null)
    toggleMenu(false)
    window.scrollTo(0, 0)
  }
  const close = () => {
    setPopup(null)
    if (location.pathname === '/pay') go('wallet')
  }
  const hide = () => {
    localStorage.setItem('amounts', hidden ? 'visible' : 'hidden')
    setHidden(!hidden)
  }
  const switchWallet = (i: number) => {
    setIdx(i)
    sessionStorage.setItem('stealth-slot', String(i))
    if (location.pathname !== '/pay') close()
  }
  const save: Save = async (fn) => {
    if (lock.current || !vault) throw new Error('Another operation is in progress.')
    lock.current = true
    try {
      const draft = structuredClone(vault)
      const tx = await fn(draft)
      await commitVault(vault, draft)
      setVault(draft)
      return tx
    } finally {
      lock.current = false
    }
  }
  const p = vault?.profiles[idx]
  const asset = (popup && 'asset' in popup && popup.asset) || 'BNB'
  const actions = (
    <div className="nav-links">
      {(Object.keys(pages) as Page[]).map((key) => {
        const Icon = pages[key]
        return (
          <button
            key={key}
            aria-current={page === key ? 'page' : undefined}
            className={page === key ? 'active' : ''}
            onClick={() => go(key)}
          >
            <Icon size={17} />
            {key === 'verify' ? 'Verify' : key[0].toUpperCase() + key.slice(1)}
          </button>
        )
      })}
    </div>
  )
  return (
    <>
      <header className="topbar">
        <div className="container header-inner">
          <button className="wordmark" onClick={() => go('wallet')} aria-label="blindside home">
            <Brand />
          </button>
          <nav aria-label="Pages">{actions}</nav>
          <div className="controls">
            <a href="/funding" className="open-funding">
              Funding <ArrowUpRight size={15} />
            </a>
            <button className="network" onClick={() => open({ type: 'network' })}>
              <NetworkIcon />
              BNB Smart Chain
              <ChevronDown size={14} />
            </button>
            {!noWallet && p ? (
              <button className="account" onClick={() => open({ type: 'account' })}>
                <i className={'avatar a' + idx} />
                {idx ? 'Demo wallet 2' : p.name}
                <ChevronDown size={14} />
              </button>
            ) : (
              <button className="weak" onClick={() => go('wallet')}>
                Open wallet
              </button>
            )}
            <button
              aria-label="How blindside works"
              className="icon help"
              onClick={() => open({ type: 'about' })}
            >
              <CircleHelp size={20} />
            </button>
            <button className="icon mobile-button" aria-label="Menu" onClick={() => toggleMenu(!menu)}>
              {menu ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>
      {menu && (
        <>
          <div className="outside" onClick={() => toggleMenu(false)} />
          <nav className="mobile-nav">
            <a href="/funding" className="open-funding">
              Funding <ArrowUpRight size={15} />
            </a>
            {actions}
            <button
              onClick={() => {
                toggleMenu(false)
                open({ type: 'network' })
              }}
            >
              <NetworkIcon />
              Network
            </button>
            <button
              onClick={() => {
                toggleMenu(false)
                open({ type: 'about' })
              }}
            >
              <BookOpen size={17} />
              How it works
            </button>
          </nav>
        </>
      )}
      <main className="container">
        {noWallet ? (
          <Verify key={route} initial={location.hash ? location.href : ''} />
        ) : p && vault ? (
          page === 'wallet' ? (
            <WalletPage {...{ p, market, onCoin, onInterval, hidden, hide, open, go }} />
          ) : page === 'activity' ? (
            <History {...{ p, hidden, open, go }} />
          ) : (
            <Perps key={idx} {...{ p, idx, market, onCoin, onInterval, open, save }} />
          )
        ) : (
          <div className="empty" role="status">
            {error || 'Opening encrypted demo wallet…'}
          </div>
        )}
      </main>
      <footer className="container">
        <span>Local demo · No real funds</span>
        <div>
          <button className="link" onClick={() => open({ type: 'about' })}>
            How it works
          </button>
          <button className="link" onClick={() => open({ type: 'token' })}>
            <Flame size={15} />
            Protocol fees
          </button>
        </div>
      </footer>
      {popup && (
        <>
          {popup.type === 'about' && (
            <Modal title="How blindside works" onClose={close}>
              <div className="prose">
                <h3>
                  <ShieldCheck />
                  Shielded balance
                </h3>
                <p>
                  This local demo stores simulated balances as encrypted notes in this browser. The balance
                  excludes perps. The 24h figure estimates price movement on current holdings using
                  Aster marks and a $1 USDC assumption.
                </p>
                <h3>
                  <ArrowLeftRight />
                  Private payments
                </h3>
                <p>
                  Shield or send with zero protocol fees. Each simulated wallet transaction uses 0.0001 BNB in
                  demo gas. A browser proof binds the recipient and amount. Only the two local wallets
                  exchange demo funds.
                </p>
                <h3>
                  <CandlestickChart />
                  Perps
                </h3>
                <p>
                  Paper trade on live or clearly marked sample data. Production deposits and payouts would be
                  public. Trading accounts, positions, timing and amounts can still be linked.
                </p>
                <p>
                  Clearing site data removes all demo wallets. The browser key is local and can be used by
                  scripts on this origin.
                </p>
                <button className="weak full" onClick={() => open({ type: 'token' })}>
                  Fees and buybacks <ArrowUpRight size={16} />
                </button>
              </div>
            </Modal>
          )}
          {popup.type === 'network' && (
            <Modal title="Network" onClose={close}>
              <div className="summary">
                <Row name="Target network">BNB Smart Chain</Row>
                <Row name="Chain ID">56</Row>
                <Row name="Native gas">BNB</Row>
                <Row name="Settlement">Local simulation</Row>
              </div>
              <p>
                When enabled, the wallet and terminal request public prices directly from Aster. The
                provider can see your IP, requested market and timing. No wallet, balance or trade data is
                sent.
              </p>
              <label className="feed line">
                Request live market data
                <input
                  type="checkbox"
                  checked={online}
                  onChange={(e) => {
                    setOnline(e.target.checked)
                    localStorage.setItem('stealth-feed', e.target.checked ? 'on' : 'off')
                  }}
                />
              </label>
              {!online && (
                <p>Sample prices only. Positions opened with live prices need a live quote to close.</p>
              )}
              <a
                className="btn full"
                href="https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/"
                target="_blank"
                rel="noreferrer"
              >
                BNB Smart Chain documentation <ArrowUpRight size={16} />
              </a>
            </Modal>
          )}
          {popup.type === 'invalid' && (
            <Modal title="Invalid payment request" onClose={close}>
              <p>Check the link with the recipient. No payment was made.</p>
            </Modal>
          )}
          {popup.type === 'token' && (
            <Modal title="Protocol fees" onClose={close}>
              <p>Proposed buyback and burn on Montra. No token is connected to this demo.</p>
              <div className="summary">
                <Row name="Shield and send">Gas only</Row>
                <Row name="BNB exit fee">1% · illustrative</Row>
                <Row name="Perps builder fee">0.025% · illustrative</Row>
              </div>
              <p>
                Half of BNB exit fees and all perps builder fees are allocated to token buybacks and burns.
                Exchange fees are separate.
              </p>
              {vault && (
                <>
                  <h3>Local allocations</h3>
                  <div className="summary">
                    <Row name="From BNB exits">
                      {amount(
                        (vault.profiles
                          .flatMap((w) => w.history)
                          .reduce((sum, t) => sum + BigInt(t.exitFee || 0), 0n) +
                          1n) /
                          2n,
                        'BNB',
                      )}{' '}
                      BNB
                    </Row>
                    <Row name="From perps">
                      {fmt(
                        vault.profiles
                          .flatMap((w) => w.history)
                          .reduce((sum, t) => sum + (t.builderFee || 0), 0),
                        6,
                      )}{' '}
                      USDC
                    </Row>
                  </div>
                  <p>No buyback or burn has been executed.</p>
                </>
              )}
            </Modal>
          )}
          {p && vault && (
            <>
              {popup.type === 'account' && (
                <Modal title="Demo wallets" onClose={close}>
                  <p>
                    Switch wallets to see both sides of a payment. These addresses are for local testing only.
                  </p>
                  {vault.profiles.map((w, i) => (
                    <div key={w.address} className="wallet-choice">
                      <button onClick={() => switchWallet(i)}>
                        <i className={'avatar a' + i} />
                        <span className="stack">
                          {w.name}
                          <small>{short(w.address)}</small>
                        </span>
                        {idx === i && <Check className="pos" size={18} />}
                      </button>
                      <CopyButton text={w.address} />
                    </div>
                  ))}
                  <h3>Public demo balances</h3>
                  <div className="summary">
                    {ASSETS.map((a) => (
                      <Row key={a} name={a}>
                        {amount(p.wallet[a], a)}
                      </Row>
                    ))}
                  </div>
                  <button className="link" onClick={() => open({ type: 'reset' })}>
                    <RotateCcw size={14} />
                    Reset demo wallets
                  </button>
                </Modal>
              )}
              {popup.type === 'reset' && (
                <Modal title="Reset both demo wallets?" onClose={close}>
                  <p>
                    This will replace both local wallets, balances, activity and paper positions. Saved
                    receipt links can still be verified.
                  </p>
                  <button
                    className="primary full"
                    onClick={async () => {
                      try {
                        const v = newVault()
                        await commitVault(vault, v, true)
                        setVault(v)
                        switchWallet(0)
                      } catch {
                        setError('Reload before resetting.')
                      }
                    }}
                  >
                    Reset demo
                  </button>
                  {error && <p role="alert">{error}</p>}
                </Modal>
              )}
              {popup.type === 'asset' && (
                <Modal title={NAMES[asset]} onClose={close}>
                  <div className="asset-summary">
                    <Token asset={asset} size={48} />
                    {amount(p.notes[asset].amount, asset)} {asset}
                  </div>
                  <div className="summary">
                    <Row name="Private balance">
                      {amount(p.notes[asset].amount, asset)} {asset}
                    </Row>
                    <Row name="Public balance">
                      {amount(p.wallet[asset], asset)} {asset}
                    </Row>
                  </div>
                  <div className="options">
                    {(['Shield', 'Send', 'Receive', 'Withdraw'] as const).map((type) => (
                      <button className="weak" key={type} onClick={() => open({ type, asset })}>
                        {type}
                      </button>
                    ))}
                  </div>
                </Modal>
              )}
              {popup.type === 'Receive' && <Receive {...{ asset, p, close }} />}
              {popup.type === 'detail' && <Detail tx={popup.tx} close={close} />}
              {('request' in popup ||
                ['Shield', 'Send', 'Withdraw', 'Fund', 'Return'].includes(popup.type)) && (
                <MovementForm
                  key={popup.type + idx}
                  {...{ vault, idx, market, save, close, open, asset }}
                  kind={popup.type as Action}
                  request={'request' in popup ? popup.request : undefined}
                  switchWallet={switchWallet}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  )
}
