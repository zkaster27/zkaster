import { useEffect, useState } from 'react'
import { BadgeCheck, ShieldAlert } from 'lucide-react'
import { CopyButton } from '../ui'
import type { VaultInfo } from './release'
import { pretty, privateAddress, type Receipt } from './links'
import { verifyReceipt } from './transactions'

export function VerifyReceipt({ v, receipt }: { v: VaultInfo; receipt: Receipt }) {
  const [attempt, retry] = useState(0)
  const [state, show] = useState<{ block: bigint; finalized: boolean } | 'loading' | 'invalid'>('loading')
  useEffect(() => {
    let live = true
    let timer: number | undefined
    show('loading')
    async function check() {
      try {
        const result = await verifyReceipt(v, receipt)
        if (!live) return
        show(result)
        if (!result.finalized) timer = window.setTimeout(check, 45000)
      } catch {
        if (live) show('invalid')
      }
    }
    void check()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [v, receipt, attempt])
  const address = privateAddress(v, receipt.recipient)
  return (
    <section className="pv-card pv-stack pv-receipt">
      <h1>Private payment receipt</h1>
      {state === 'loading' ? (
        <p role="status">Checking the vault and transaction…</p>
      ) : state === 'invalid' ? (
        <>
          <h2>
            <ShieldAlert />
            Payment unverified
          </h2>
          <p role="alert">
            The vault payment could not be verified. It may still be pending, or the receipt may be incorrect.
            Check the recipient’s balance before relying on it.
          </p>
          <button type="button" className="weak" onClick={() => retry((n) => n + 1)}>
            Check again
          </button>
        </>
      ) : (
        <>
          <h2 className="pv-success">
            <BadgeCheck />
            Vault payment verified
          </h2>
          <strong className="pv-total">
            {pretty(v, BigInt(receipt.amount))} {v.asset.symbol}
          </strong>
          <div className="pv-field">
            Private recipient<code>{address}</code>
            <CopyButton text={address} label="Copy address" className="link" />
          </div>
          <div className="pv-field">
            Transaction<code>{receipt.tx}</code>
          </div>
          <div className="pv-field">
            Vault<code>{v.address}</code>
            <small>BNB Smart Chain · Block {String(state.block)}</small>
            <span role="status">
              {state.finalized ? 'Finalized on BNB Smart Chain' : 'Included in a block · Waiting for finality'}
            </span>
          </div>
          <p>
            The vault recorded a commitment for this recipient and amount. The recipient must scan their
            wallet to check decryption and whether the note is still unspent.
          </p>
          <p>
            This link discloses the recipient and amount. The public transaction can identify its gas payer.
          </p>
        </>
      )}
      <a className="btn weak" href="/private">
        Open private wallet
      </a>
    </section>
  )
}
