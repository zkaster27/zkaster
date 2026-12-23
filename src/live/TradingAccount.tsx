import { createPortal } from 'react-dom'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { getAddress, type EIP1193Provider } from 'viem'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { switchToBsc } from '../bsc-wallet'
import { approveTrading, connected, request } from './trading-venue'
import { devices } from './device'
import { useWallet } from './WalletSession'
import './aster.css'
import type { Coin, Market } from '../markets/market'
import { emptyPerps, loadAccount, type TradingSnapshot } from './account'
import { useView } from '../account/navigation'
import { saveTradingTarget, useTradingTarget } from './trading-target'
import './account.css'

const Ticket = lazy(() => import('./TradeTicket'))

const when = (time: number) => new Date(time).toLocaleString()

function Rows({ title, labels, rows }: { title: string; labels: string[]; rows?: string[][] }) {
  return (
    <section className="ta-list">
      <h3>{title}</h3>
      {!rows ? (
        <p>{title} unavailable. Refresh the account.</p>
      ) : !rows.length ? (
        <p>{title === 'Positions' ? 'No open positions' : 'No ' + title.toLowerCase() + '.'}</p>
      ) : (
        <div className="ta-rows">
          {rows.map((values, i) => (
            <dl key={i}>
              {values.map((value, j) => (
                <div key={labels[j]}>
                  <dt>{labels[j]}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      )}
    </section>
  )
}

export function AccountDetails({
  data,
  detail,
  onlyLists,
}: {
  onlyLists?: boolean
  data: TradingSnapshot
  detail?: HTMLDivElement | null
}) {
  const [view, switchTo] = useView('ledger', 'Positions')
  const fees = data.fills?.some((f) => f.fee !== undefined && f.feeToken)
  const lists = (
    <>
      {detail && (
        <div className="one-filters">
          {['Positions', 'Open orders', 'Recent fills'].map((t) => (
            <button key={t} aria-pressed={view === t} onClick={() => switchTo(t)}>
              {t === 'Recent fills' ? 'Trade history' : t}
            </button>
          ))}
        </div>
      )}
      {(!detail || view === 'Positions') && (
        <Rows
          title="Positions"
          labels={['Market', 'Side', 'Size', 'Entry', 'Liquidation', 'Unrealized P&L']}
          rows={data.positions.map((p) => [
            p.coin,
            p.side,
            p.size,
            '$' + p.entry,
            p.liquidation === null ? 'Unavailable' : '$' + p.liquidation,
            '$' + p.pnl,
          ])}
        />
      )}
      {(!detail || view === 'Open orders') && (
        <Rows
          title="Open orders"
          labels={['Market', 'Side', 'Type', 'Remaining', 'Limit', 'Trigger']}
          rows={data.orders?.map((o) => [
            o.coin,
            o.side,
            o.kind + (o.reduceOnly ? ' · Reduce only' : ''),
            o.remaining,
            '$' + o.price,
            o.trigger ? '$' + o.trigger : '—',
          ])}
        />
      )}
      {(!detail || view === 'Recent fills') && (
        <Rows
          title="Recent fills"
          labels={['Market', 'Side', 'Size', 'Price', 'Trading fee', 'Time']}
          rows={data.fills?.map((f) => [
            f.coin,
            f.side,
            f.size,
            '$' + f.price,
            f.fee !== undefined && f.feeToken ? f.fee + ' ' + f.feeToken : '—',
            when(f.time),
          ])}
        />
      )}
      {fees && (!detail || view === 'Recent fills') && (
        <small>Fees are reported by Aster. Fills include trades placed elsewhere.</small>
      )}
      {!detail && (
        <small>
          Orders and the last 10 fills are for the selected market. Review positions and open orders before
          trading.
        </small>
      )}
      {detail && view === 'Recent fills' && <small>Last 10 fills · {data.coin}USDT</small>}
    </>
  )
  if (onlyLists) return detail ? createPortal(lists, detail) : null
  const margin = (
    <dl className="ta-margin">
      <div>
        <dt>Available margin</dt>
        <dd>{data.long} USDT</dd>
      </div>
      <div>
        <dt>Margin balance</dt>
        <dd>{data.equity} USDT</dd>
      </div>
      <div>
        <dt>Margin used</dt>
        <dd>${data.used}</dd>
      </div>
      <div>
        <dt>Maintenance margin</dt>
        <dd>${data.maintenance}</dd>
      </div>
    </dl>
  )
  return detail ? (
    createPortal(
      <>
        {lists}
        {margin}
      </>,
      detail,
    )
  ) : (
    <>
      {margin}
      {lists}
    </>
  )
}

export function AccountFeed({
  detail,
  historyOnly,
  market,
  embedded = false,
  tradingAccess,
  address,
  coin,
  provider,
}: {
  detail?: HTMLDivElement | null
  embedded?: boolean
  historyOnly?: boolean
  market?: Market
  tradingAccess?: ReactNode
  address: string
  coin: Coin
  provider?: EIP1193Provider
}) {
  const [data, setData] = useState<TradingSnapshot>()

  const [busy, setBusy] = useState(true)
  const [refresh, retry] = useState(0)
  useEffect(() => {
    if (!provider) return
    const session = provider
    let current: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    let expiry: ReturnType<typeof setTimeout>
    const stop = () => {
      current?.abort()
      current = undefined
      clearTimeout(timer)
      clearTimeout(expiry)
    }
    async function read() {
      if (document.hidden || !navigator.onLine) return
      const controller = new AbortController()
      current = controller
      setBusy(true)
      const deadline = setTimeout(() => controller.abort(), 9_000)
      try {
        const snapshot = await loadAccount(address, coin, controller.signal, session)
        if (current !== controller || controller.signal.aborted) return
        clearTimeout(expiry)
        setData(snapshot)
        const ttl = 30_000 - Math.max(0, Date.now() - snapshot.time)
        expiry = setTimeout(() => setData(undefined), ttl)
      } catch {
        controller.abort()
        if (current === controller) setData(undefined)
      } finally {
        clearTimeout(deadline)
        if (current === controller) {
          current = undefined
          setBusy(false)
          timer = setTimeout(read, 20_000)
        }
      }
    }
    function resume() {
      stop()
      setData(undefined)
      const visible = !document.hidden && navigator.onLine
      setBusy(visible)
      if (visible) timer = setTimeout(read, 0)
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('offline', resume)
    window.addEventListener('online', resume)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('offline', resume)
      window.removeEventListener('online', resume)
    }
  }, [address, coin, refresh, provider])
  if (!provider) return historyOnly ? null : <>{tradingAccess}</>
  if (historyOnly) return data ? <AccountDetails data={data} detail={detail} onlyLists /> : null
  const noMargin = data?.long === '0' && data.short === '0'
  const empty = embedded && data && emptyPerps(data)
  return (
    <>
      {!empty && (
        <div className="line ta-sync">
          <small role="status">
            {busy && !(embedded && data)
              ? 'Checking Aster…'
              : data
                ? embedded
                  ? 'Updated ' + new Date(data.time).toLocaleTimeString()
                  : 'Account snapshot · ' + when(data.time)
                : 'Couldn’t load this account. Check your connection and refresh.'}
          </small>
          <button type="button" className="link" disabled={busy} onClick={() => retry((n) => n + 1)}>
            <RefreshCw size={14} className={busy ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      )}
      {data?.bnb && Number(data.bnb) > 0 && (
        <p>
          Aster futures balance · {data.bnb} BNB
          {noMargin ? ' · No USDT margin available.' : ''}
        </p>
      )}
      {empty && <p>Fund your perps balance to start trading.</p>}
      {!embedded && noMargin && (
        <div className="ta-empty">
          <p>
            No margin available to open a {coin} position. Check recent funding or add collateral before
            opening a trade.
          </p>
          <a className="link" href="/activity">
            Funding activity <ArrowUpRight size={14} />
          </a>
        </div>
      )}
      {!empty && (
        <Suspense fallback={<p role="status">Loading order entry…</p>}>
          <Ticket
            owner={address}
            coin={coin}
            provider={provider}
            account={data}
            live={market}
            reload={() => retry((n) => n + 1)}
          />
        </Suspense>
      )}
      {data && <AccountDetails data={data} detail={detail} onlyLists={!!empty} />}
    </>
  )
}

export function TradingAccount({ coin = 'BNB', market }: { coin?: Coin; market?: Market }) {
  const { connection, connect, busy, error } = useWallet()
  const target = useTradingTarget()
  const mismatch = connection && target && target.address !== getAddress(connection.owner)
  const [session, setSession] = useState<EIP1193Provider>()
  const [message, report] = useState('')
  const [working, wait] = useState(false)
  const [until, expire] = useState(0)
  useEffect(() => {
    if (!session) return
    const timer = setTimeout(() => setSession(undefined), Math.max(0, until - Date.now()))
    return () => {
      clearTimeout(timer)
      devices.delete(session)
    }
  }, [session, until, connection])
  useEffect(() => {
    setSession(undefined)
    report('')
  }, [connection])
  async function enable() {
    if (!connection || working) return
    wait(true)
    report('')
    try {
      const { provider } = connection,
        user = getAddress(connection.owner)
      if (Number(await provider.request({ method: 'eth_chainId' })) !== 56) await switchToBsc(provider)
      await connected(provider, user)
      const agent = privateKeyToAccount(generatePrivateKey())
      const until = Date.now() + 86400000
      await approveTrading(
        user,
        { address: agent.address, name: 'BS' + agent.address.slice(2, 14), until },
        async (data) => {
          const types = {
            ...data.types,
            EIP712Domain: [
              { name: 'name', type: 'string' },
              { name: 'version', type: 'string' },
              { name: 'chainId', type: 'uint256' },
              { name: 'verifyingContract', type: 'address' },
            ],
          }
          return provider.request({
            method: 'eth_signTypedData_v4',
            params: [user, JSON.stringify({ ...data, types })],
          })
        },
      )
      await connected(provider, user)
      devices.set(provider, {
        owner: user,
        address: agent.address,
        until,
        sign: (data) => agent.signTypedData(data),
      })
      try {
        await request(provider, user, 'GET account')
      } catch (e) {
        devices.delete(provider)
        throw e
      }
      expire(until)
      setSession(provider)
    } catch {
      report('Could not confirm Aster access. Check your wallet signature and retry.')
    } finally {
      wait(false)
    }
  }
  return (
    <section id="trade" className="panel trading-account aster-trade">
      <div className="line ta-title">
        <h2>Aster perps</h2>
        <a className="link" href="/funding?direction=return">
          Withdraw
        </a>
      </div>
      {!connection ? (
        <button disabled={busy} onClick={() => connect()}>
          Connect trading wallet
        </button>
      ) : (
        <>
          <code>{connection.owner}</code>
          {mismatch ? (
            <>
              <p>Your selected Aster account is {target.address}. Switch to that wallet before trading.</p>
              <button onClick={() => connect(true)}>Switch trading wallet</button>
            </>
          ) : (
            <>
              <button
                className="link"
                onClick={() => {
                  try {
                    saveTradingTarget(connection.owner, coin)
                    location.assign('/funding')
                  } catch {
                    report('Tab storage is unavailable.')
                  }
                }}
              >
                Fund this account
              </button>
              {session === connection.provider && devices.has(session) ? (
                <>
                  <AccountFeed
                    key={coin + connection.owner}
                    address={connection.owner}
                    provider={session}
                    coin={coin}
                    market={market}
                  />
                  <button className="weak" onClick={() => setSession(undefined)}>
                    Forget trading key in this tab
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Sign once to read your account and trade perpetuals for up to 24 hours. This key stays in
                    this tab and cannot withdraw funds. Orders can cause losses.
                  </p>
                  <button className="primary" disabled={working} onClick={enable}>
                    {working ? 'Checking access…' : 'Enable Aster trading'}
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
      {(message || error) && <p role="alert">{message || error}</p>}
    </section>
  )
}
