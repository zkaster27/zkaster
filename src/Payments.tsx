import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  LoaderCircle,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import type { Open, Save } from './App'
import {
  amount,
  ASSETS,
  estimate,
  fmt,
  maxSpend,
  move,
  paymentUrl,
  readPayment,
  readReceipt,
  receiptUrl,
  short,
  units,
  type Action,
  type Asset,
  type Payment,
  type Profile,
  type Transaction,
  type Vault,
} from './ledger'
import { verifyReceipt, type Receipt } from './proof'
import type { Market } from './markets'
import { CopyButton, eventNames, Modal, Row, Token } from './ui'

function AmountInput({
  asset,
  change,
  value,
  setValue,
  options = ASSETS,
}: {
  asset: Asset
  change: (v: Asset) => void
  value: string
  setValue: (v: string) => void
  options?: readonly Asset[]
}) {
  return (
    <div className="amount-box">
      <input
        aria-label="Amount"
        autoComplete="off"
        type="text"
        inputMode="decimal"
        maxLength={42}
        placeholder="0.00"
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/^\./, '0.'))}
      />
      <label className="pair">
        <Token asset={asset} size={23} />
        {asset}
        {options.length > 1 && <ChevronDown size={15} />}
        <select
          aria-label="Asset"
          disabled={options.length === 1}
          value={asset}
          onChange={(e) => change(e.target.value as Asset)}
        >
          {options.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
    </div>
  )
}

type FormProps = {
  vault: Vault
  idx: number
  market: Market
  save: Save
  open: Open
  close: () => void
  asset: Asset
  kind: Action
  request?: Payment
  switchWallet: (i: number) => void
}
export function MovementForm({
  vault,
  idx,
  market,
  save,
  open,
  close,
  asset: initial,
  kind,
  request,
  switchWallet,
}: FormProps) {
  const p = vault.profiles[idx],
    other = vault.profiles[1 - idx]
  const [asset, change] = useState<Asset>(request?.asset ?? (kind === 'Return' ? 'USDC' : initial))
  const [value, setValue] = useState(request?.amount ?? '')
  const [recipient, setRecipient] = useState(request?.recipient ?? (kind === 'Withdraw' ? p.address : ''))
  const [error, setError] = useState('')
  const [review, setReview] = useState<{ price: number; status: Market['status'] } | null>(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const title = {
    Shield: 'Shield assets',
    Send: 'Send privately',
    Withdraw: 'Withdraw',
    Fund: 'Fund perps',
    Return: 'Return to wallet',
  }[kind]
  const available = amount(maxSpend(p, kind, asset), asset)
  const local = vault.profiles.find((w) => w.address === recipient.toLowerCase())
  const m = {
    kind,
    asset,
    amount: value,
    recipient: recipient.trim(),
    bnbPrice: review?.price ?? market.marks.BNB,
  }
  const result = review ? estimate(p, m) : null
  const hint = {
    Shield: 'Move public demo funds into an encrypted note. Deposits on a live network would be public.',
    Send: local
      ? 'The recipient gets a private balance and a receipt without your address.'
      : 'Only local demo wallets receive funds. Other addresses simulate an external send with a receipt.',
    Withdraw: 'Send to a public address. A live withdrawal would reveal the recipient and amount.',
    Fund: 'Simulate funding a separate Aster account. The demo credits USDC immediately.',
    Return: 'Return unused paper collateral to your encrypted USDC balance. No bridge is used in this demo.',
  }[kind]
  const submit = async () => {
    if (working.current) return
    setError('')
    try {
      if (!review) {
        estimate(p, m)
        if (kind === 'Fund' && asset === 'BNB' && market.status === 'stale')
          throw new Error('Wait for the BNB quote to refresh.')
        setReview({ price: m.bnbPrice, status: market.status })
        return
      }
      working.current = true
      setBusy(true)
      const tx = await save((draft) => move(draft, idx, m))
      open({ type: 'detail', tx })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Operation failed. Try again.')
    } finally {
      setBusy(false)
      working.current = false
    }
  }
  return (
    <Modal
      title={
        review
          ? 'Review ' +
            { Shield: 'deposit', Send: 'payment', Withdraw: 'withdrawal', Fund: 'funding', Return: 'return' }[
              kind
            ]
          : title
      }
      onClose={close}
      busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {!review ? (
          <>
            {request && (
              <div className="notice">Payment request · Check the address and amount before sending.</div>
            )}
            <div className="line field-label">
              <span>Amount</span>
              <button type="button" className="link" onClick={() => setValue(available)}>
                Max {fmt(Number(available), 6)} {asset}
              </button>
            </div>
            <AmountInput
              {...{ asset, change, value, setValue }}
              options={kind === 'Fund' ? ['BNB', 'USDC'] : kind === 'Return' ? ['USDC'] : ASSETS}
            />
            {(kind === 'Send' || kind === 'Withdraw') && (
              <>
                <label htmlFor="recipient" className="field-label">
                  Recipient
                </label>
                <input
                  id="recipient"
                  autoComplete="off"
                  placeholder={kind === 'Send' ? '0x address or payment link' : '0x address'}
                  value={recipient}
                  maxLength={1000}
                  onChange={(e) => {
                    const v = e.target.value.trim()
                    setRecipient(v)
                    setError('')
                    if (kind === 'Send' && v.includes('://')) {
                      try {
                        const r = readPayment(v)
                        change(r.asset)
                        setValue(r.amount)
                        setRecipient(r.recipient)
                      } catch {
                        setError('This is not a valid local payment request.')
                      }
                    }
                  }}
                />
                <div className="line quick-recipient">
                  <button
                    type="button"
                    className="link"
                    onClick={() => setRecipient(kind === 'Withdraw' ? p.address : other.address)}
                  >
                    {kind === 'Withdraw'
                      ? 'My public address'
                      : 'Use ' + other.name + ' · ' + short(other.address)}
                  </button>
                  {kind === 'Send' && local === p && request && (
                    <button type="button" className="link" onClick={() => switchWallet(1 - idx)}>
                      Switch payer
                    </button>
                  )}
                </div>
              </>
            )}
            {kind === 'Fund' && (
              <div className="summary">
                <Row name="Perps account">{short(p.trading)}</Row>
                <Row name="Available margin">{fmt(p.available, 6)} USDC</Row>
              </div>
            )}
            <p>{hint}</p>
          </>
        ) : (
          result && (
            <>
              <div className="asset-summary">
                <Token asset={asset} size={36} />
                {amount(result.n, asset)} {asset}
              </div>
              <div className="summary">
                <Row name="From">
                  {kind === 'Shield'
                    ? 'Public demo wallet'
                    : kind === 'Return'
                      ? 'Perps margin'
                      : 'Private balance'}
                </Row>
                <Row name="To">
                  {kind === 'Fund' ? short(p.trading) + ' · Perps' : recipient || 'Private balance'}
                </Row>
                <Row name="Protocol fee">
                  {asset === 'BNB' && (kind === 'Withdraw' || kind === 'Fund')
                    ? amount(result.exitFee, asset) + ' BNB (1%)'
                    : 'Free'}
                </Row>
                {kind !== 'Return' && <Row name="Demo gas">0.0001 BNB</Row>}
                {kind === 'Fund' && asset === 'BNB' && (
                  <Row name="BNB price">
                    {fmt(review.price, 5)} USDC · {review.status}
                  </Row>
                )}
                <Row name="Net amount">
                  {kind === 'Fund'
                    ? fmt(result.credit, 6) + ' USDC'
                    : amount(result.net, asset) + ' ' + asset}
                </Row>
              </div>
              <p>{hint}</p>
            </>
          )
        )}
        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          {review && !busy && (
            <button
              type="button"
              onClick={() => {
                setReview(null)
                setError('')
              }}
            >
              Edit
            </button>
          )}
          <button type="submit" className="primary full" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle size={17} className="spin" />
                {['Shield', 'Return'].includes(kind) ? 'Encrypting…' : 'Proving in browser…'}
              </>
            ) : review ? (
              'Confirm ' + kind.toLowerCase()
            ) : (
              'Review'
            )}
            {!busy && <ArrowRight size={17} />}
          </button>
        </div>
        <small className="caption">Local demo · No real funds move</small>
      </form>
    </Modal>
  )
}

export function Receive({ asset: initial, p, close }: { asset: Asset; p: Profile; close: () => void }) {
  const [asset, change] = useState(initial)
  const [value, setValue] = useState('')
  let valid = true
  try {
    if (value) units(value, asset)
  } catch {
    valid = false
  }
  const url = paymentUrl({ recipient: p.address, asset, amount: value })
  return (
    <Modal title="Receive payment" onClose={close}>
      <p>
        Share a payment request with a demo wallet. This link includes your address and the requested amount.
      </p>
      <div className="qr">
        {valid ? <QRCodeSVG value={url} size={157} marginSize={2} /> : <XCircle size={48} color="black" />}
      </div>
      <div className="address">
        <code>{p.address}</code>
        <CopyButton text={p.address} />
      </div>
      <div className="field-label">Requested amount · optional</div>
      <AmountInput {...{ asset, change, value, setValue }} />
      {valid ? (
        <div className="copy-request">
          <CopyButton label="Copy payment link" text={url} className="primary full" />
        </div>
      ) : (
        <p role="alert">Enter a valid amount.</p>
      )}
      <small className="caption">Local testing only. Never send real tokens to this address.</small>
    </Modal>
  )
}

export function Detail({ tx, close }: { tx: Transaction; close: () => void }) {
  const link = tx.receipt ? receiptUrl(tx.receipt) : ''
  return (
    <Modal title={eventNames[tx.kind]} onClose={close}>
      <div className="asset-summary">
        <Token asset={tx.asset} size={38} />
        {amount(tx.units, tx.asset)} {tx.asset}
      </div>
      <div className="summary">
        <Row name="Status">
          <span className="pos">
            <CheckCircle2 size={14} /> Demo complete
          </span>
        </Row>
        <Row name="Details">{tx.details}</Row>
        {tx.recipient && <Row name="Recipient">{tx.recipient}</Row>}
        <Row name="Time">{new Date(tx.time).toLocaleString()}</Row>
        {tx.exitFee && BigInt(tx.exitFee) > 0n && (
          <Row name="Exit fee">
            {amount(tx.exitFee, tx.asset)} {tx.asset}
          </Row>
        )}
        {tx.gas && <Row name="Gas">0.0001 BNB</Row>}
        {tx.pnl != null && <Row name="Gross P&L">{fmt(tx.pnl, 6)} USDC</Row>}
        {tx.builderFee != null && <Row name="Builder fee">{fmt(tx.builderFee, 6)} USDC</Row>}
        {tx.exchangeFee != null && <Row name="Exchange fee">{fmt(tx.exchangeFee, 6)} USDC</Row>}
      </div>
      {link && (
        <>
          <p>
            The receipt reveals the recipient and amount, without a sender address. Anyone with the link can
            verify the demo proof.
          </p>
          <div className="options">
            <a href={link} target="_blank" rel="noreferrer" className="btn">
              <ShieldCheck size={16} />
              Verify
            </a>
            <CopyButton label="Copy receipt" text={link} className="primary" />
          </div>
        </>
      )}
      {!link && (
        <button className="weak full" onClick={close}>
          Done
        </button>
      )}
    </Modal>
  )
}

export function Verify({ initial }: { initial: string }) {
  const [raw, setRaw] = useState(initial)
  const [checked, setChecked] = useState<Receipt | null>(null)
  const [phase, setPhase] = useState<'empty' | 'checking' | 'valid' | 'bad' | 'failed'>('empty')
  const run = useRef(0)
  async function check(value: string) {
    const current = ++run.current
    setPhase('checking')
    let r
    try {
      r = readReceipt(value)
    } catch {
      setPhase('bad')
      return
    }
    try {
      const ok = await verifyReceipt(r)
      if (current !== run.current) return
      setChecked(ok ? r : null)
      setPhase(ok ? 'valid' : 'bad')
    } catch {
      if (current === run.current) setPhase('failed')
    }
  }
  useEffect(() => {
    if (initial) void check(initial)
  }, [initial])
  return (
    <section className="panel verify">
      <BadgeCheck size={38} className="accent" />
      <h1>Verify a receipt</h1>
      <p>Check a shared payment proof in this browser. No wallet required.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void check(raw)
        }}
      >
        <input
          aria-label="Receipt link"
          autoComplete="off"
          placeholder="Paste a receipt link"
          value={raw}
          onChange={(e) => {
            run.current++
            setRaw(e.target.value)
            setPhase('empty')
          }}
        />
        <button className="primary" disabled={!raw.trim() || phase === 'checking'}>
          {phase === 'checking' ? 'Checking…' : 'Verify'}
        </button>
      </form>
      {phase === 'valid' && checked && (
        <>
          <h3 className="pos">
            <CheckCircle2 size={18} />
            Valid demo proof
          </h3>
          <div className="summary">
            <Row name="Amount">
              {amount(checked.amount, checked.asset as Asset)} {checked.asset}
            </Row>
            <Row name="Recipient">{checked.recipient}</Row>
            <Row name="Commitment">{short(checked.paymentCommitment)}</Row>
          </div>
        </>
      )}
      {phase === 'bad' && <p role="alert">This receipt is invalid or has been changed.</p>}
      {phase === 'failed' && <p role="alert">Could not run the verifier. Reload and retry.</p>}
      <p className="notice">
        Verification checks a local zero-knowledge proof. It cannot confirm delivery or blockchain settlement.
      </p>
    </section>
  )
}
