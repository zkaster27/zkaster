import { useEffect, useState } from 'react'
import { formatEther } from 'viem'
import { ArrowRight, Wallet } from 'lucide-react'
import { connect, requireAccount, type Payer } from './service'
import { reader, type VaultInfo } from './release'
import { quantity } from './links'
import type { Entry } from './journal'
import { grossFor, exitValue, shieldedFrom } from './transactions'
import { startFunding } from './funding'

export default function FundPerps({
  vault,
  history,
  available,
  onReady,
}: {
  vault: VaultInfo
  history: readonly Entry[]
  available: bigint
  onReady: (id: string) => void | Promise<void>
}) {
  const [payer, setPayer] = useState<Payer>()
  const [amount, change] = useState('')
  const [gas, reserve] = useState('')
  const [consent, allow] = useState(false)
  const [error, report] = useState('')
  const [busy, wait] = useState(false)
  const [manual, showManual] = useState(false)
  const [previous, last] = useState('')
  useEffect(() => {
    if (!payer) return
    const provider = payer.provider
    function clear() {
      setPayer(undefined)
      allow(false)
      showManual(true)
      report('Your wallet changed. Reconnect the receiving account to continue.')
    }
    const accounts = (list: readonly string[]) => {
      if (list[0]?.toLowerCase() !== payer.address.toLowerCase()) clear()
    }
    const check = () => {
      if (!document.hidden) void requireAccount(payer).catch(clear)
    }
    provider.on?.('accountsChanged', accounts)
    provider.on?.('chainChanged', clear)
    provider.on?.('disconnect', clear)
    document.addEventListener('visibilitychange', check)
    return () => {
      provider.removeListener?.('accountsChanged', accounts)
      provider.removeListener?.('chainChanged', clear)
      provider.removeListener?.('disconnect', clear)
      document.removeEventListener('visibilitychange', check)
    }
  }, [payer])
  const values = () => {
    const target = quantity(vault, amount),
      fuel = quantity(vault, gas)
    const net = target + fuel,
      gross = grossFor(vault, net)
    return { target, fuel, net, gross }
  }
  const payout = (() => {
    try {
      return values()
    } catch {
      return
    }
  })()
  const maximum = (() => {
    try {
      const net = exitValue(vault, available).net
      const fuel = quantity(vault, gas)
      return net > fuel ? net - fuel : 0n
    } catch {
      return 0n
    }
  })()
  async function proceed(sign: boolean, choose = true) {
    if (busy) return
    wait(true)
    report('')
    try {
      if (!sign) {
        const prior = payer?.address ?? previous
        if (payer) last(payer.address)
        allow(false)
        setPayer(undefined)
        showManual(true)
        const account = await connect(choose)
        if (
          history.some(
            (e) => e.kind === 'Shield' && e.confirmed && shieldedFrom(vault, e.data, account.address),
          )
        )
          throw Error(
            'This account shielded funds here. Choose a different account to keep the payout separate.',
          )
        if (choose && account.address === prior)
          throw Error(
            'Your wallet returned the same address. Switch accounts in your wallet, then use the active account below.',
          )
        reserve('')
        showManual(false)
        last('')
        setPayer(account)
        // This is a user-editable allowance for gas, not a fixed deposit fee.
        const price = await reader.getGasPrice().catch(() => 0n)
        if (price > 0n) {
          const gasEstimate = await reader
            .estimateGas({ account: account.address, to: account.address, value: 0n })
            .catch(() => 0n)
          if (gasEstimate > 0n) reserve(formatEther(gasEstimate * price * 3n))
        }
        return
      }
      if (!payer || !consent) return
      const { target, fuel, gross } = values()
      if (gross > available) throw Error('Reduce the amount to cover the withdrawal fee and gas.')
      const id = await startFunding(vault, payer, target, fuel)
      await onReady(id)
    } catch (e) {
      report(
        e instanceof Error && e.constructor === Error && e.message.length < 155
          ? e.message
          : 'Check your wallet selection, network and signature, then try again.',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <div className="pv-stack">
      <h2>Fund perps</h2>
      <p>
        Withdraw BNB to a separate BNB Smart Chain account you control. Then use that account to send BNB
        directly to your Aster futures account.
      </p>
      <p>
        Choose a different account from the one you used to shield. The payout, deposit and trading activity
        are public and may be linked by amount or timing.
      </p>
      {payer && <code>{payer.address}</code>}
      {error && <p role="alert">{error}</p>}
      <button className="weak" disabled={busy} onClick={() => void proceed(false)}>
        <Wallet size={16} />
        {payer ? 'Change receiving wallet' : 'Connect receiving wallet'}
      </button>
      {manual && !busy && (
        <div className="pv-stack">
          <p>
            Open your wallet extension or app. Switch to a fresh BNB Smart Chain account and connect it to
            this site, then return here.
          </p>
          <button type="button" onClick={() => void proceed(false, false)}>
            Use active account
          </button>
        </div>
      )}
      {payer && (
        <>
          <label className="pv-field">
            BNB to deposit
            <input
              aria-label="BNB to deposit"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              disabled={busy}
              onChange={(e) => {
                change(e.target.value.trim())
                allow(false)
              }}
            />
          </label>
          <label className="pv-field">
            BNB for gas
            <input
              aria-label="BNB for gas"
              inputMode="decimal"
              placeholder="0.00"
              value={gas}
              disabled={busy}
              onChange={(e) => {
                reserve(e.target.value.trim())
                allow(false)
              }}
            />
          </label>
          <p>
            Keep enough BNB for the deposit payment. Gas can change. Any unused reserve stays in this wallet.
          </p>
          {maximum > 0n && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                change(formatEther(maximum))
                allow(false)
              }}
            >
              Use max · {formatEther(maximum)} BNB
            </button>
          )}
          {payout && payout.gross > available && (
            <p role="alert">Reduce the deposit amount to leave room for gas and the exit fee.</p>
          )}
          {payout && (
            <div className="pv-stack">
              <span>Vault withdrawal · {formatEther(payout.gross)} BNB</span>
              <span>Exit fee · {formatEther(payout.gross - payout.net)} BNB</span>
              <strong>Wallet receives {formatEther(payout.net)} BNB</strong>
            </div>
          )}
          <label className="pv-check">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => allow(e.target.checked)}
            />
            I control this receiving account. I’ll review the withdrawal and deposit payment separately.
          </label>
          <button
            className="btn"
            disabled={busy || !payout || payout.gross > available || !consent}
            onClick={() => void proceed(true)}
          >
            Verify receiving wallet
            <ArrowRight size={16} />
          </button>
        </>
      )}
      {busy && <p role="status">Checking the receiving wallet…</p>}
    </div>
  )
}
