import { useEffect, useRef, useState } from 'react'
import { getAddress } from 'viem'
import type { Account } from '../account/identity'
import { useWallet } from './WalletSession'
import { openWithdrawals, type Activity, type Review, type WithdrawalSession } from './withdrawal'
import { OrderError } from './trading-venue'

export default function Withdraw({ account }: { account?: Account }) {
  const { connection, connect, busy, error } = useWallet()
  const owner = account?.owner ?? (connection && getAddress(connection.owner))
  const [session, bind] = useState<WithdrawalSession>(),
    [limits, update] = useState<Record<string, string>>({}),
    [rows, show] = useState<Activity[]>()
  const [asset, choose] = useState('BNB'),
    [amount, change] = useState(''),
    [receiver, target] = useState(''),
    [review, setReview] = useState<Review>()
  const [message, report] = useState(''),
    [working, wait] = useState(false),
    [receipt, record] = useState<string | null>()
  const active = useRef<AbortController | undefined>(undefined),
    pending = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    bind(undefined)
    update({})
    show(undefined)
    setReview(undefined)
    record(undefined)
    report('')
    target('')
    change('')
    wait(false)
    pending.current = false
    return () => controller.abort()
  }, [owner, account, account ? undefined : connection])
  async function run(op: 'open' | 'refresh' | 'review' | 'submit') {
    const signal = active.current?.signal
    if (!owner || !signal || signal.aborted || pending.current) return
    pending.current = true
    wait(true)
    report('')
    try {
      if (session && Date.now() >= session.until) {
        bind(undefined)
        setReview(undefined)
        report('Withdrawal approval expired. Load balances to renew it.')
        return
      }
      const current =
        session ??
        (await openWithdrawals(
          account ? { account, owner } : { provider: connection!.provider, owner },
          signal,
        ))
      signal.throwIfAborted()
      bind(current)
      if (op === 'review') {
        const next = await current.review(asset, amount.trim(), receiver.trim())
        if (!signal.aborted) setReview(next)
        return
      }
      if (op === 'submit' && review) {
        setReview(undefined)
        const id = await current.submit(review)
        if (signal.aborted) return
        record(id)
        change('')
      }
      const [balances, history] = await Promise.all([
        current.balances(),
        current.history().catch(() => undefined),
      ])
      signal.throwIfAborted()
      update(balances)
      show(history)
      if (!(asset in balances)) choose(Object.keys(balances)[0])
    } catch (e) {
      if (!signal.aborted)
        report(
          e instanceof OrderError
            ? e.message
            : (e as { code?: number }).code === 4001
              ? 'Wallet request declined.'
              : 'Unable to confirm withdrawal details. Refresh to check activity.',
        )
    } finally {
      if (!signal.aborted) {
        pending.current = false
        wait(false)
      }
    }
  }
  return (
    <section className="one-card one-stack aster-fund">
      <h2>Withdraw to BNB Smart Chain</h2>
      {!owner ? (
        <>
          <button disabled={busy} onClick={() => connect()}>
            Connect trading wallet
          </button>
          {error && <p>{error}</p>}
        </>
      ) : (
        <>
          <div>
            Trading account<code>{owner}</code>
          </div>
          {!session ? (
            <>
              <p>
                Authorize withdrawals for this session. Blindside checks your public IP through ipify for
                Aster’s required IP list. The key stays in memory and its approval lasts 24 hours. You approve
                each payout separately.
              </p>
              <button className="primary" disabled={working} onClick={() => run('open')}>
                Load withdrawal balances
              </button>
              {!account && (
                <button className="link" disabled={working} onClick={() => connect(true)}>
                  Change trading wallet
                </button>
              )}
            </>
          ) : (
            <>
              {receipt !== undefined ? (
                <>
                  {receipt ? (
                    <p role="status">Withdrawal submitted · {receipt}</p>
                  ) : (
                    <p role="alert">Submission unconfirmed. Check activity before trying again.</p>
                  )}
                  <button onClick={() => record(undefined)}>New withdrawal</button>
                </>
              ) : review ? (
                <>
                  <strong>
                    {review.amount} {review.asset}
                  </strong>
                  <div>
                    Recipient<code>{review.receiver}</code>
                  </div>
                  <p>
                    Withdrawal fee · {review.fee} {review.asset}
                  </p>
                  <button className="primary" disabled={working} onClick={() => run('submit')}>
                    Confirm withdrawal
                  </button>
                  <button disabled={working} onClick={() => setReview(undefined)}>
                    Edit withdrawal
                  </button>
                </>
              ) : (
                limits[asset] !== undefined && (
                  <>
                    <label className="pv-field">
                      Asset
                      <select
                        value={asset}
                        disabled={working}
                        onChange={(e) => {
                          choose(e.target.value)
                          change('')
                        }}
                      >
                        {Object.keys(limits)
                          .sort((a, b) => Number(limits[b]) - Number(limits[a]))
                          .map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                      </select>
                    </label>
                    <div className="line">
                      Available · {limits[asset]} {asset}
                      <button className="link" onClick={() => change(limits[asset])}>
                        Max
                      </button>
                    </div>
                    <label className="pv-field">
                      Withdrawal amount
                      <input
                        value={amount}
                        disabled={working}
                        inputMode="decimal"
                        placeholder="0.00"
                        onChange={(e) => change(e.target.value)}
                      />
                    </label>
                    <label className="pv-field">
                      BNB Smart Chain recipient
                      <input
                        value={receiver}
                        disabled={working}
                        placeholder="0x…"
                        onChange={(e) => target(e.target.value)}
                      />
                    </label>
                    {connection && (
                      <button className="link" onClick={() => target(connection.owner)}>
                        Use connected wallet
                      </button>
                    )}
                    <button disabled={working} className="primary" onClick={() => run('review')}>
                      Review withdrawal
                    </button>
                  </>
                )
              )}
              <div className="line">
                <h3>Transfer activity</h3>
                <button className="link" disabled={working} onClick={() => run('refresh')}>
                  Refresh
                </button>
              </div>
              {!rows ? (
                <p>Activity unavailable.</p>
              ) : !rows.length ? (
                <p>No transfers yet.</p>
              ) : (
                rows.map((r) => (
                  <details key={r.type + r.id}>
                    <summary>
                      {r.type === 'WITHDRAW' ? 'Withdrawal' : 'Deposit'} · {r.amount} {r.asset} · {r.state}
                    </summary>
                    <small>{new Date(r.time).toLocaleString()}</small>
                    <code>{r.id}</code>
                    {r.txHash && <code>{r.txHash}</code>}
                  </details>
                ))
              )}
            </>
          )}
        </>
      )}
      {working && <p role="status">Checking withdrawal…</p>}
      {message && <p role="alert">{message}</p>}
    </section>
  )
}
