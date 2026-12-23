import { createPortal } from 'react-dom'
import { useEffect, useMemo, useState } from 'react'
import { Monitor, Lock, ChevronRight, Timer, KeyRound, ShieldCheck, Check, X, CircleX } from 'lucide-react'
import { CopyButton } from '../ui'
import { AccountFeed } from '../live/TradingAccount'
import type { Coin, Market } from '../markets/market'
import type { Settings } from './Workspace'
import { rewrapBackup } from '../privacy/backup'
import { download, saved, rememberBackup } from '../privacy/Access'
import {
  agentProvider,
  changeAccess,
  ownerKey,
  sessions,
  verifyPassword,
  type SessionInfo,
  type Account,
} from './identity'
function TradePermission({
  target,
  busy,
  error,
  approve,
  cancel,
}: {
  target?: SessionInfo
  busy: boolean
  error: string
  approve: (password: string) => Promise<void>
  cancel: () => void
}) {
  const [password, set] = useState('')
  const [later, defer] = useState(false)
  if (later && !target)
    return (
      <button className="weak" onClick={() => defer(false)}>
        Enable trading
      </button>
    )
  return (
    <form
      className="one-stack"
      onSubmit={(event) => {
        event.preventDefault()
        void approve(password)
        set('')
      }}
    >
      <div className="permission-icon">
        <KeyRound />
      </div>
      <h2>{target ? 'Forget device?' : 'Enable Aster trading?'}</h2>
      {!target && (
        <div className="permissions">
          <span>
            <Check />
            Place and cancel orders
          </span>
          <span>
            <Check />
            Open and close positions
          </span>
          <span>
            <Check />
            Change leverage
          </span>
          <span>
            <CircleX />
            Withdrawals use separate owner approval
          </span>
        </div>
      )}
      <p>
        {target
          ? 'This removes the local key. The venue approval remains valid until expiry. Open orders and positions remain active.'
          : 'Anyone with access to this session can trade and cause losses. Access lasts 24 hours. This Aster key cannot withdraw.'}
      </p>
      <label className="pv-field">
        Account passphrase
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          disabled={busy}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className={target ? 'danger' : 'primary'} disabled={busy || !password}>
        {busy ? 'Confirming…' : target ? 'Forget trading key' : 'Enable on this device'}
      </button>
      <button
        type="button"
        className="link"
        disabled={busy}
        onClick={
          target
            ? cancel
            : () => {
                set('')
                defer(true)
              }
        }
      >
        {target ? 'Keep session active' : 'Maybe later'}
      </button>
    </form>
  )
}

export function Devices({
  a,
  coin,
  detail,
  historyOnly,
  market,
}: {
  historyOnly?: boolean
  market?: Market
  a: Account
  coin?: Coin
  detail?: HTMLDivElement | null
}) {
  const [list, show] = useState<SessionInfo[]>(),
    [error, report] = useState(''),
    [failed, unavailable] = useState(false),
    [busy, wait] = useState(false),
    [target, select] = useState<SessionInfo>(),
    [rev, refresh] = useState(0)
  useEffect(() => {
    let live = true
    const sync = () =>
      sessions(a)
        .then((rows) => {
          if (live) {
            show(rows)
            unavailable(false)
          }
        })
        .catch(() => {
          if (live) {
            show(undefined)
            unavailable(true)
          }
        })
    void sync()
    const id = setInterval(sync, 30000)
    return () => {
      live = false
      clearInterval(id)
    }
  }, [a, rev, historyOnly])
  const local = list?.find((d) => d.local)
  const provider = useMemo(
    () => (local ? agentProvider(a, local) : undefined),
    [a, local?.address, local?.until],
  )
  async function approve(password: string) {
    if ((!coin && !target) || busy || !password || !list || (coin && local)) return
    wait(true)
    report('')
    try {
      await verifyPassword(a, password)
      await changeAccess(a, target)
      select(undefined)
      show(undefined)
      refresh((r) => r + 1)
    } catch {
      report('Couldn’t confirm access. Check your passphrase and try again.')
    } finally {
      wait(false)
    }
  }
  const approval = (
    <TradePermission
      target={target}
      busy={busy}
      error={error}
      approve={approve}
      cancel={() => {
        select(undefined)
        report('')
      }}
    />
  )
  const access = failed ? (
    <p role="alert">
      Couldn’t verify trading access.{' '}
      <button className="link" onClick={() => refresh((r) => r + 1)}>
        Try again
      </button>
    </p>
  ) : !list ? (
    <p role="status">Checking access…</p>
  ) : undefined
  if (coin && historyOnly)
    return (
      <AccountFeed
        key={coin}
        embedded
        address={a.owner}
        coin={coin}
        detail={detail}
        provider={provider}
        historyOnly
      />
    )
  if (coin)
    return (
      <section className="one-card one-stack" id="trade">
        {detail &&
          createPortal(
            <div className="perps-links">
              <a href={coin === 'BNB' ? '/fund-perps' : '/fund-perps?market=' + coin}>Fund perps</a>
              <a href={'/fund-perps?return&market=' + coin}>
                Withdraw <ChevronRight size={14} />
              </a>
            </div>,
            detail,
          )}
        <AccountFeed
          key={coin + (local?.address ?? '')}
          address={a.owner}
          coin={coin}
          detail={detail}
          embedded
          provider={provider}
          tradingAccess={access ?? approval}
          market={market}
        />
      </section>
    )
  return (
    <section className="one-stack">
      <h2>Trading sessions</h2>
      <p>Manage the trading key stored on this device. Withdrawals use separate owner approval.</p>
      {target && (
        <div className="device-item">
          <Monitor /> {target.local ? 'This device' : target.name}
          <small>Trading key · Withdrawals signed separately</small>
          <small>Active until {new Date(target.until).toLocaleString()}</small>
        </div>
      )}
      {access ??
        (target ? (
          approval
        ) : (
          <>
            {!list?.length && <p>No trading key on this device.</p>}
            {list?.map((d) => (
              <div className="one-row" key={d.address}>
                <Monitor />
                <div>
                  {d.local ? 'This device' : d.name}
                  <small>Active until {new Date(d.until).toLocaleString()}</small>
                </div>
                <button className="weak" onClick={() => select(d)}>
                  Forget device
                </button>
              </div>
            ))}
            <button className="link" onClick={() => refresh((r) => r + 1)}>
              Refresh access
            </button>
          </>
        ))}
    </section>
  )
}

function NewBackup({ a, settings }: { a: Account; settings: Settings }) {
  const [pass, current] = useState(''),
    [next, change] = useState(''),
    [again, confirm] = useState('')
  const [file, store] = useState(''),
    [status, tell] = useState(''),
    [busy, setBusy] = useState(false)
  const [done, finish] = useState(false)
  const [checked, check] = useState(false)
  return (
    <form
      className="one-stack"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || done) return
        setBusy(true)
        try {
          if (!file) {
            if (next !== again) throw Error()
            await verifyPassword(a, pass)
            const data = await rewrapBackup(a.seed, next)
            a.signal.throwIfAborted()
            store(data)
            download(data)
            tell('Choose the new backup file you saved to confirm the change.')
          } else {
            a.signal.throwIfAborted()
            if (!checked) return
            if (saved() === a.raw) rememberBackup(file)
            settings.updateBackup(file)
            finish(true)
            tell('Passphrase changed for this session. Keep your new backup file safe.')
          }
        } catch {
          tell('Could not update the backup. Check your passphrases and browser storage.')
        } finally {
          setBusy(false)
          current('')
          change('')
          confirm('')
        }
      }}
    >
      <h2>Change passphrase</h2>
      <p>
        This creates a new encrypted backup of the same account. Old backup files still work with their old
        passphrase. Other devices are unchanged.
      </p>
      {!file ? (
        <>
          <label>
            Current passphrase
            <input
              required
              type="password"
              autoComplete="current-password"
              value={pass}
              onChange={(e) => current(e.target.value)}
            />
          </label>
          <label>
            New passphrase
            <input
              required
              minLength={12}
              maxLength={256}
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => change(e.target.value)}
            />
          </label>
          <label>
            Confirm new passphrase
            <input
              required
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => confirm(e.target.value)}
            />
          </label>
        </>
      ) : (
        !done && (
          <>
            <button type="button" className="weak" onClick={() => download(file)}>
              Download again
            </button>
            <label>
              New backup file
              <input
                type="file"
                required
                accept=".json"
                onChange={async (e) => {
                  const input = e.currentTarget,
                    f = input.files?.[0]
                  check(false)
                  try {
                    if (!f || f.size > 2048 || (await f.text()) !== file) throw Error()
                    if (input.files?.[0] === f) {
                      check(true)
                      tell('New backup verified. Confirm to use the new passphrase.')
                    }
                  } catch {
                    if (input.files?.[0] === f) tell('Choose the new backup you just downloaded.')
                  }
                }}
              />
            </label>
          </>
        )
      )}
      {status && <p role="status">{status}</p>}
      {!done && (
        <button className="primary" disabled={busy || (!!file && !checked)}>
          {file ? 'Confirm change' : 'Download new backup'}
        </button>
      )}
    </form>
  )
}

const options = [
  [
    'backup',
    'Account backup',
    'One backup restores your balances and trading account.',
    ShieldCheck,
    'Download',
  ],
  ['password', 'Passphrase', 'Used to unlock blindside on this device.', KeyRound, 'Change'],
  ['timer', 'Auto-lock', 'Lock after a period of inactivity.', Timer, ''],
  ['sessions', 'Trading sessions', 'Manage devices with trading access.', Monitor, 'Manage'],
  ['advanced', 'Advanced', 'Trading address and key export', Lock, 'Open'],
] as const
export function Profile({ a, lock, settings }: { a: Account; lock: () => void; settings: Settings }) {
  const [selected, select] = useState(
    new URLSearchParams(location.search).has('sessions') ? 'sessions' : 'advanced',
  )
  return (
    <div className="one-grid one-settings">
      <section className="one-card">
        <div className="one-row">
          <h1>My account</h1>
          <button className="weak" onClick={lock}>
            <Lock size={15} /> Lock account
          </button>
        </div>
        <p>Self-custodial account</p>
        <div className="setting-list">
          {options.map(([id, title, subtitle, Icon, action]) => (
            <button
              className="setting"
              key={id}
              aria-pressed={id === selected}
              onClick={() => {
                if (id === 'backup') download(a.raw)
                else {
                  select(id)
                  if (matchMedia('(max-width:920px)').matches)
                    requestAnimationFrame(() =>
                      document.querySelector('.setting-panel')?.scrollIntoView({ block: 'start' }),
                    )
                }
              }}
            >
              <span className="event-icon">
                <Icon size={18} />
              </span>
              <span>
                {title}
                <small>{subtitle}</small>
              </span>
              <b>{action || settings.minutes + ' minutes'}</b>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
      </section>
      {selected && (
        <aside className="one-card one-stack setting-panel" key={selected}>
          <button aria-label="Close" className="icon one-close" onClick={() => select('')}>
            <X size={20} />
          </button>
          {selected === 'advanced' ? (
            <Advanced a={a} />
          ) : selected === 'password' ? (
            <NewBackup a={a} settings={settings} />
          ) : selected === 'sessions' ? (
            <Devices a={a} />
          ) : (
            <>
              <h2>Auto-lock</h2>
              <p>
                Lock this session after inactivity. Open positions, orders and device permissions stay active.
              </p>
              <select
                aria-label="Auto-lock interval"
                value={settings.minutes}
                onChange={(e) => settings.setMinutes(Number(e.target.value))}
              >
                {[1, 5, 10, 15, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'minute' : 'minutes'}
                  </option>
                ))}
              </select>
            </>
          )}
        </aside>
      )}
    </div>
  )
}
function Advanced({ a }: { a: Account }) {
  const [password, set] = useState(''),
    [reveal, show] = useState(false),
    [error, report] = useState('')
  useEffect(() => {
    const hide = () => {
      set('')
      show(false)
    }
    document.addEventListener('visibilitychange', hide)
    const timer = reveal ? setTimeout(hide, 30000) : undefined
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [reveal])
  return (
    <>
      <h2>Advanced</h2>
      <p>
        blindside creates a separate public trading address automatically. Your account backup covers it too.
      </p>
      <div>
        Public trading address
        <div className="one-row">
          <code>{a.owner}</code>
          <CopyButton text={a.owner} />
        </div>
      </div>
      <div className="permission-icon">
        <KeyRound />
      </div>
      <h3>Export trading key</h3>
      <p>
        Anyone with this key can move your trading funds. Never share it with support. This key cannot restore
        shielded funds.
      </p>
      {reveal ? (
        <>
          <code>{ownerKey(a.seed)}</code>
          <button className="weak" onClick={() => show(false)}>
            Hide key
          </button>
        </>
      ) : (
        <>
          <label>
            Account passphrase
            <input
              type="password"
              placeholder="Enter passphrase"
              autoComplete="current-password"
              value={password}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <button
            className="weak"
            disabled={!password}
            onClick={async () => {
              try {
                await verifyPassword(a, password)
                if (!document.hidden) {
                  report('')
                  show(true)
                }
              } catch {
                report('Check your passphrase.')
              } finally {
                set('')
              }
            }}
          >
            <Lock size={16} />
            Verify and reveal key
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>External wallets</summary>
        <a href="/funding">Previous external wallet transfers ↗</a>
        <a href="/perps?external">Open an existing external trading account ↗</a>
      </details>
    </>
  )
}
