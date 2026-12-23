import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { EIP1193Provider } from 'viem'
import { ArrowLeftRight, ChevronDown, CircleUserRound, LogOut, Wallet, X } from 'lucide-react'
import { CopyButton } from '../ui'
import { clearTradingTarget } from './trading-target'
import { injectedWallet, selectWallet, selectionError } from './wallet-choice'

type Connection = { provider: EIP1193Provider; owner: string }
export const shortAddress = (owner: string) => owner.slice(0, 6) + '…' + owner.slice(-4)

function useSession() {
  const [connection, setConnection] = useState<Connection>()
  const [fundingBusy, setFundingBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [hidden, hide] = useState(false)
  const [logoutId, signOut] = useState(0)
  const [resetId, reset] = useState(0)
  const current = useRef(0)
  const pending = useRef(false)

  // A wallet connection is read-only. Never restore it from browser storage,
  // auto-select a trading account or use it to authorize a transfer.
  const disconnect = useCallback((explicit = true) => {
    current.current++
    pending.current = false
    setConnection(undefined)
    setBusy(false)
    setError('')
    if (explicit) {
      clearTradingTarget()
      signOut((n) => n + 1)
    }
    reset((id) => id + 1)
  }, [])

  const onSignIn = useCallback(({ provider, owner }: Connection) => {
    current.current++
    pending.current = false
    setBusy(false)
    setError('')
    setConnection({ owner, provider })
  }, [])

  useEffect(() => {
    if (!connection) return
    const { owner, provider } = connection
    const epoch = current.current
    let live = true
    const resetAccount = () => {
      // Some providers emit accountsChanged synchronously while the account
      // picker is opening, before React has removed this previous listener.
      if (live && epoch === current.current) disconnect(false)
    }
    const changed = (accounts: readonly string[]) => {
      if (accounts[0]?.toLowerCase() !== owner.toLowerCase()) resetAccount()
    }
    const check = () => {
      if (!document.hidden) void provider.request({ method: 'eth_accounts' }).then(changed, resetAccount)
    }
    provider.on?.('accountsChanged', changed)
    provider.on?.('disconnect', resetAccount)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      live = false
      provider.removeListener?.('accountsChanged', changed)
      provider.removeListener?.('disconnect', resetAccount)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [connection, disconnect])

  async function connect(choose = false) {
    if (pending.current) return
    if (choose) disconnect(false)
    const epoch = ++current.current
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const provider = injectedWallet()
      const owner = await selectWallet(provider, choose)
      if (current.current === epoch) setConnection({ owner, provider })
    } catch (e) {
      if (current.current === epoch) setError(selectionError(e))
    } finally {
      if (current.current === epoch) {
        pending.current = false
        setBusy(false)
      }
    }
  }
  return {
    connection,
    connect,
    disconnect,
    resetId,
    logoutId,
    fundingBusy,
    setFundingBusy,
    busy,
    error,
    setError,
    hidden,
    hide,
    onSignIn,
  }
}

const Session = createContext<ReturnType<typeof useSession> | null>(null)
export function WalletProvider({ children }: { children: ReactNode }) {
  const session = useSession()
  return <Session.Provider value={session}>{children}</Session.Provider>
}
export function useWallet() {
  const session = useContext(Session)
  if (!session) throw Error('Wallet context unavailable')
  return session
}

export function WalletButton({ path }: { path: string }) {
  const { connection, connect, disconnect, busy, fundingBusy, error, setError } = useWallet()
  const [open, expand] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const owner = connection?.owner
  useEffect(() => {
    expand(false)
    setError('')
  }, [path, owner, setError])
  useEffect(() => {
    if (!open && !error) return
    const outside = (event: Event) => {
      if (!wrapper.current?.contains(event.target as Node)) {
        expand(false)
        setError('')
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        expand(false)
        setError('')
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, error, setError])
  return (
    <div className="site-wallet" ref={wrapper}>
      {owner ? (
        <>
          <button
            type="button"
            ref={trigger}
            className="weak wallet-switch"
            aria-expanded={open}
            aria-controls={open ? 'account-menu' : undefined}
            onClick={() => expand(!open)}
          >
            <span className="account-avatar" aria-hidden="true" />
            {shortAddress(owner)} <ChevronDown size={15} />
          </button>
          {open && (
            <div className="wallet-menu" id="account-menu">
              <div className="menu-address">
                <small>BNB Smart Chain wallet</small>
                <code>{owner}</code>
              </div>
              <a href="/profile" onClick={() => expand(false)}>
                <CircleUserRound size={16} />
                My Profile
              </a>
              <CopyButton label="Copy address" text={owner} className="wallet-copy" />
              <button type="button" disabled={fundingBusy} onClick={() => void connect(true)}>
                <ArrowLeftRight size={16} />
                Switch account
              </button>
              <button type="button" disabled={fundingBusy} onClick={() => disconnect()}>
                <LogOut size={16} />
                Disconnect wallet
              </button>
            </div>
          )}
        </>
      ) : (
        <button
          type="button"
          ref={trigger}
          className="primary wallet-connect"
          disabled={busy || fundingBusy}
          onClick={() => void connect()}
          aria-describedby="wallet-details"
          title="Shares your public address with BNB Smart Chain’s RPC to read your balance. No signature required."
        >
          <Wallet size={17} />
          {busy ? 'Connecting…' : 'Connect wallet'}
        </button>
      )}
      <span className="site-sr" id="wallet-details">
        blindside reads your public balance through BNB Smart Chain’s RPC. No signature required.
      </span>
      {error && (
        <div className="wallet-menu wallet-error" role="alert">
          {error}
          <button
            className="icon"
            type="button"
            aria-label="Dismiss wallet message"
            onClick={() => setError('')}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
