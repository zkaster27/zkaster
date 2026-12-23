import { DepositDetails } from './DepositDetails'
import { useEffect, useRef, useState } from 'react'
import { formatEther, getAddress } from 'viem'
import { useWallet } from './WalletSession'
import { useTradingTarget } from './trading-target'
import { validTradingAddress } from './account'
import type { Account } from '../account/identity'
import Withdraw from './Withdraw'
import {
  reviewDeposit,
  submitDeposit,
  confirmDeposit,
  treasury,
  deposits,
  type Receipt,
  type Review,
} from './aster-deposit'
import './aster.css'

export function DepositHistory({ owner }: { owner: string }) {
  const rows = deposits(owner)
  return (
    <section className="one-stack">
      <h2>Aster deposits</h2>
      {rows.length === 0 ? (
        <p>No deposits recorded on this device.</p>
      ) : (
        rows.map((r) => <DepositDetails key={r.hash} item={r} />)
      )}
    </section>
  )
}

export function Funding({
  owner,
  account,
  back = false,
  payoutId,
}: {
  owner?: string
  account?: Account
  back?: boolean
  payoutId?: string
}) {
  const { connection, connect, busy, error, setFundingBusy } = useWallet()
  const target = useTradingTarget()
  const [amount, change] = useState(''),
    [review, setReview] = useState<Review>(),
    [receipt, setReceipt] = useState<Receipt>()
  const [message, report] = useState(''),
    [working, wait] = useState(false),
    pending = useRef(false)
  const [payout, setPayout] = useState<string>()
  const recipient = owner ?? target?.address ?? connection?.owner
  const transfer =
    payoutId ?? (!owner && location.hash.startsWith('#transfer=') ? location.hash.slice(10) : '')
  useEffect(() => {
    if (!transfer || !import.meta.env.STEALTH_PRIVATE) return
    let live = true
    void import('../privacy/funding')
      .then((m) => m.loadTransfer(transfer))
      .then((t) => {
        if (live) {
          setPayout(t.owner)
          change(t.amount)
        }
      })
      .catch(() => {
        if (live) report('Cannot verify the private payout. Check your receiving wallet.')
      })
    return () => {
      live = false
    }
  }, [transfer])
  useEffect(() => {
    setReview(undefined)
  }, [connection, recipient])
  async function execute() {
    if (pending.current || !connection || !recipient || !validTradingAddress(recipient)) return
    pending.current = true
    wait(true)
    setFundingBusy(true)
    report('')
    const { provider, owner: from } = connection
    try {
      if (transfer && (!payout || getAddress(payout) !== getAddress(from)))
        throw Error('Connect the verified receiving wallet.')
      if (!review) {
        setReview(await reviewDeposit(provider, from, recipient, amount))
      } else {
        setReview(undefined)
        if (review.from !== getAddress(from) || review.recipient !== getAddress(recipient))
          throw Error('Account changed. Review again.')
        const record = await submitDeposit(provider, review, true)
        setReceipt(record)
        if (transfer && import.meta.env.STEALTH_PRIVATE)
          void import('../privacy/funding').then((m) => m.forgetTransfer(transfer))
        report('Waiting for BNB Smart Chain confirmations…')
        report(
          (await confirmDeposit(record))
            ? 'Confirmed on BNB Smart Chain. Check your perps balance for credit.'
            : 'Transaction reverted. Check activity.',
        )
      }
    } catch (e) {
      report(
        (e as { code?: number }).code === 4001
          ? 'Wallet request declined.'
          : e instanceof Error && e.constructor === Error && e.message.length < 140
            ? e.message
            : review
              ? 'Deposit unconfirmed. Check your wallet and activity before retrying.'
              : 'Could not simulate this deposit. Check the network and BNB balance.',
      )
    } finally {
      pending.current = false
      wait(false)
      setFundingBusy(false)
    }
  }
  if (back) return <Withdraw account={account} />
  return (
    <section className="one-card one-stack aster-fund">
      <h2>{review ? 'Review deposit' : receipt ? 'Aster deposit' : 'Fund Aster perps'}</h2>
      {receipt ? (
        <>
          <strong>{receipt.amount} BNB</strong>
          <code>{receipt.hash}</code>
          <DepositDetails item={receipt} />
          <a className="btn primary" href={owner ? '/perps' : '/perps?external'}>
            View perps
          </a>
        </>
      ) : (
        <>
          <p>
            Deposit native BNB on BNB Smart Chain. Aster credits BNB. Available USDT margin depends on your
            collateral settings.
          </p>
          {payout && (
            <div>
              <p>Vault payout verified. Connect the receiving wallet to continue.</p>
              <code>{payout}</code>
            </div>
          )}
          {recipient && (
            <div>
              Aster trading address<code>{recipient}</code>
            </div>
          )}
          {connection && (
            <div>
              Paying wallet<code>{connection.owner}</code>
            </div>
          )}
          {review ? (
            <>
              <strong>{formatEther(review.value)} BNB</strong>
              <div>
                Aster futures contract<code>{treasury}</code>
              </div>
              <small>Estimated gas allowance · {formatEther(review.gas * review.gasPrice)} BNB</small>
            </>
          ) : (
            <label className="pv-field">
              Amount in BNB
              <input
                value={amount}
                disabled={working || !!transfer}
                inputMode="decimal"
                placeholder="0.00"
                onChange={(e) => change(e.target.value)}
              />
            </label>
          )}
          <p>This public deposit links both addresses. Only fund a trading address you control.</p>
          {connection ? (
            <button
              className="primary"
              disabled={working || !amount || !recipient || (!!transfer && !payout)}
              onClick={execute}
            >
              {working ? 'Checking…' : review ? 'Confirm in wallet' : 'Review deposit'}
            </button>
          ) : (
            <button className="primary" disabled={busy} onClick={() => connect()}>
              Connect BNB wallet
            </button>
          )}
          {review && (
            <button disabled={working} onClick={() => setReview(undefined)}>
              Edit amount
            </button>
          )}
          {!review && connection && (
            <button className="link" disabled={working} onClick={() => connect(true)}>
              Change paying wallet
            </button>
          )}
          {!owner && !review && (
            <a className="link" href="/profile?external">
              Choose a separate trading wallet
            </a>
          )}
          {owner && !transfer && import.meta.env.STEALTH_PRIVATE && !review && (
            <a className="link" href="/fund-perps?private">
              Fund from private balance
            </a>
          )}
        </>
      )}
      {(message || error) && <p role="status">{message || error}</p>}
    </section>
  )
}
export default function AsterFunding({ activity = false }: { activity?: boolean }) {
  const { connection, connect, busy, error } = useWallet()
  return (
    <main className="container">
      <div className="aster-page">
        {activity ? (
          <section className="panel one-stack">
            {connection ? (
              <DepositHistory owner={connection.owner} />
            ) : (
              <>
                <h2>Funding activity</h2>
                <button disabled={busy} onClick={() => connect()}>
                  Connect BNB wallet
                </button>
                {error && <p>{error}</p>}
              </>
            )}
            <a className="link" href="/funding">
              Fund Aster perps
            </a>
          </section>
        ) : (
          <Funding back={new URLSearchParams(location.search).get('direction') === 'return'} />
        )}
      </div>
    </main>
  )
}
