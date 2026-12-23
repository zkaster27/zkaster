import { useMemo, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { CopyButton } from '../ui'
import { paymentLink, privateAddress } from './links'
import { publish, type Payer } from './service'
import type { VaultInfo } from './release'

export function Share({
  value,
  label,
  qr = false,
  compact = false,
}: {
  value: string
  label: string
  qr?: boolean
  compact?: boolean
}) {
  return (
    <div className="pv-share">
      {qr && <QRCodeSVG value={value} size={184} marginSize={4} level="M" title={label} />}
      <code>{value}</code>
      {!compact && <CopyButton className="weak" text={value} label={'Copy ' + label} />}
    </div>
  )
}

export function Receive({
  compact,
  v,
  recipient,
  directory,
  payer,
  connect,
  busy,
  run,
}: {
  compact?: boolean
  v: VaultInfo
  recipient: string
  directory: boolean
  payer?: Payer
  connect: () => void
  busy: boolean
  run: (message: string, op: () => Promise<void>) => void
}) {
  const [mode, choose] = useState<'address' | 'link'>(compact ? 'link' : 'address')
  const [amount, update] = useState('')
  const [expiry, until] = useState(0)
  const [permission, permit] = useState(false)
  const [notice, message] = useState('')
  const address = useMemo(() => privateAddress(v, recipient), [v, recipient])
  let link = '',
    error = ''
  try {
    if (mode === 'link') link = paymentLink(v, recipient, amount, expiry)
  } catch (e) {
    error = e instanceof Error ? e.message : 'Check the requested amount.'
  }
  function listing(remove: boolean) {
    if (!permission || !payer) return
    const account = payer
    run('Checking directory signature', async () => {
      permit(false)
      message('')
      try {
        await publish(v, account, remove ? '' : recipient)
        message(
          remove
            ? 'Listing removed. Previously shared addresses still work.'
            : 'Listing published for seven days.',
        )
      } catch {
        throw Error('Could not verify the directory update. Check your account before trying again.')
      }
    })
  }
  return (
    <div className="pv-stack">
      {compact && (
        <>
          {!error && (
            <QRCodeSVG
              className="payment-qr"
              value={mode === 'link' ? link : address}
              size={222}
              marginSize={4}
              level="M"
              title={mode === 'link' ? 'Payment link' : 'Private address'}
            />
          )}
          <label className="pv-field">
            {mode === 'link' ? 'Your payment link' : 'Private address'}
            <input readOnly onFocus={(e) => e.target.select()} value={mode === 'link' ? link : address} />
          </label>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>
              Share this {mode === 'link' ? 'link' : 'address'} to receive shielded {v.asset.symbol} without
              revealing your public address.
            </p>
          )}
          {!error && (
            <CopyButton
              className="primary"
              text={mode === 'link' ? link : address}
              label={mode === 'link' ? 'Copy payment link' : 'Copy address'}
            />
          )}
          <button className="link" onClick={() => choose(mode === 'link' ? 'address' : 'link')}>
            {mode === 'link' ? 'Show private address' : 'Show payment link'}
          </button>
        </>
      )}
      <details className="one-tools" open={!compact}>
        <summary hidden={!compact}>QR code and payment options</summary>
        <div className="pv-tabs">
          <button type="button" aria-pressed={mode === 'address'} onClick={() => choose('address')}>
            blindside address
          </button>
          <button type="button" aria-pressed={mode === 'link'} onClick={() => choose('link')}>
            Payment link
          </button>
        </div>
        <p>
          Receive {v.asset.symbol} in this vault. Share this only with people you intend to pay you. Reusing
          an address can link payments.
        </p>
        {mode === 'address' ? (
          <Share label="address" value={address} compact={compact} qr={!compact} />
        ) : (
          <>
            <label className="pv-field">
              Requested amount ({v.asset.symbol})
              <input
                inputMode="decimal"
                placeholder="Optional"
                value={amount}
                onChange={(e) => update(e.target.value)}
              />
            </label>
            <label className="pv-check">
              <input
                type="checkbox"
                checked={!!expiry}
                onChange={(e) => until(e.target.checked ? Date.now() + 86400000 : 0)}
              />
              Expire this request in 24 hours
            </label>
            {error ? (
              <p role="alert">{error}</p>
            ) : (
              <Share label="payment link" value={link} compact={compact} qr={!compact} />
            )}
            <p>
              Anyone with this link sees your address and requested amount. Expiration applies to the request
              only.
            </p>
          </>
        )}
      </details>
      {directory && (
        <details className="pv-details">
          <summary>Receive through a public wallet address</summary>
          <div className="pv-stack">
            <p>
              Publish a signed link between this blindside address and a public wallet for seven days. Anyone
              can look it up. Removing it cannot erase copies.
            </p>
            {!payer ? (
              <button type="button" className="weak" disabled={busy} onClick={connect}>
                Connect BNB Smart Chain wallet
              </button>
            ) : (
              <>
                <code>{payer.address}</code>
                <label className="pv-check">
                  <input type="checkbox" checked={permission} onChange={(e) => permit(e.target.checked)} />I
                  understand this directory is public.
                </label>
                <div className="pv-buttons">
                  <button
                    type="button"
                    className="weak"
                    disabled={busy || !permission}
                    onClick={() => listing(false)}
                  >
                    Sign listing
                  </button>
                  <button
                    type="button"
                    className="link"
                    disabled={busy || !permission}
                    onClick={() => listing(true)}
                  >
                    Remove listing
                  </button>
                </div>
                {notice && <p role="status">{notice}</p>}
              </>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
