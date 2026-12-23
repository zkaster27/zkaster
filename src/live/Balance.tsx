import { useEffect, useState } from 'react'
import type { Address } from 'viem'
import { price as formatPrice } from '../Chart'
import { useWallet } from './WalletSession'
import { percent } from './overview-feed'
import { ArrowDownLeft, ArrowUpRight, CircleUserRound, Eye, EyeOff, RefreshCw } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { CopyButton, Modal, Token } from '../ui'
import { nativeBalance, estimate, bnbText, walletAddress } from './balance-read'
import './balance.css'

type Props = { price?: number; change?: number; busy?: boolean }
type Snapshot = { amount: bigint; at: number }

function useBalance(address: Address, hidden: boolean) {
  const [revision, retry] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [checking, setChecking] = useState(true)
  useEffect(() => {
    let pending: AbortController | undefined
    let next: ReturnType<typeof setTimeout>, expiry: ReturnType<typeof setTimeout>
    function stop() {
      clearTimeout(next)
      clearTimeout(expiry)
      pending?.abort()
      pending = undefined
    }
    async function read() {
      if (hidden || document.hidden || !navigator.onLine) return
      const request = new AbortController()
      pending = request
      setChecking(true)
      try {
        const amount = await nativeBalance(address, request.signal)
        if (pending !== request) return
        clearTimeout(expiry)
        setSnapshot({ amount, at: Date.now() })
        expiry = setTimeout(() => setSnapshot(undefined), 45000)
      } catch {
        if (pending === request) setSnapshot(undefined)
      } finally {
        if (pending === request) {
          pending = undefined
          setChecking(false)
          next = setTimeout(read, 30000)
        }
      }
    }
    function resume() {
      stop()
      setSnapshot(undefined)
      setChecking(!hidden && !document.hidden && navigator.onLine)
      void read()
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
    }
  }, [address, hidden, revision])
  return { snapshot, checking, refresh: () => retry((n) => n + 1) }
}

function Connected({
  address,
  price,
  hidden,
  toggle,
}: {
  address: Address
  price?: number
  hidden: boolean
  toggle: () => void
}) {
  const [receive, setReceive] = useState(false)
  const { snapshot, checking, refresh } = useBalance(address, hidden)
  const exact = snapshot && !hidden ? bnbText(snapshot.amount) : undefined
  const usd = snapshot && !hidden ? estimate(snapshot.amount, price) : undefined
  return (
    <>
      <section className="hero live-balance">
        <h2>
          <Token asset="BNB" size={20} /> Public balance
          <button
            type="button"
            className="icon"
            aria-label={hidden ? 'Show balance' : 'Hide balance'}
            onClick={toggle}
          >
            {hidden ? <EyeOff /> : <Eye />}
          </button>
          {!hidden && (
            <button
              type="button"
              className="icon"
              aria-label="Refresh balance"
              onClick={refresh}
              disabled={checking}
            >
              <RefreshCw className={checking ? 'spin' : ''} />
            </button>
          )}
        </h2>
        <div
          className="total live-amount"
          data-digits={!exact ? '' : exact.length > 15 ? 'long' : exact.length > 9 ? 'medium' : ''}
          aria-live="polite"
        >
          {hidden ? '••••••' : (exact ?? '—')} {!hidden && <span>BNB</span>}
        </div>
        <div className="live-estimate" role="status">
          {hidden ? (
            'Balance hidden'
          ) : snapshot ? (
            <>
              {usd && <strong>{usd}</strong>}
              <span>
                Updated{' '}
                {new Date(snapshot.at).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </>
          ) : checking ? (
            'Checking balance…'
          ) : (
            <>
              Balance unavailable{' '}
              <button type="button" className="link" onClick={refresh}>
                Try again
              </button>
            </>
          )}
        </div>
        <div className="actions">
          <a className="btn" href="/funding">
            <ArrowUpRight size={17} />
            Fund perps
          </a>
          <button type="button" onClick={() => setReceive(true)}>
            <ArrowDownLeft />
            Receive BNB
          </button>
          <div className="live-wallet-id">
            <span>
              {address.slice(0, 6)}…{address.slice(-4)}
            </span>
            <CopyButton text={address} />
          </div>
        </div>
      </section>
      {receive && <ReceiveBNB address={address} close={() => setReceive(false)} />}
    </>
  )
}
export function ReceiveBNB({ address, close }: { address: string; close: () => void }) {
  return (
    <Modal title="Receive BNB" onClose={close}>
      <div className="live-receive">
        <p>
          Send only native BNB on BNB Smart Chain (chain 56). Check the network and full address before
          sending.
        </p>
        <div className="qr">
          <QRCodeSVG value={address} size={157} marginSize={4} title="BNB Smart Chain wallet address" />
        </div>
        <code>{address}</code>
        <CopyButton text={address} label="Copy address" className="primary full" />
      </div>
    </Modal>
  )
}
export default function Balance({ price, change, busy }: Props) {
  const { connection, hidden, hide } = useWallet()
  const address = walletAddress(connection?.owner)
  // Remount on every address transition so neither a pending response nor an
  // open receive dialog from the previous wallet can carry into the next one.
  if (address)
    return (
      <Connected
        key={address}
        address={address}
        price={price}
        hidden={hidden}
        toggle={() => hide((h) => !h)}
      />
    )
  return (
    <section className="hero live-balance public-price" aria-label="Public wallet">
      <h2>
        <Token asset="BNB" size={21} />
        Public balance
      </h2>
      <div className="total live-headline">— BNB</div>
      <p>Connect your BNB Smart Chain wallet to see your BNB.</p>
      <div className="live-estimate">
        {change !== undefined ? (
          <>
            <b className={change < 0 ? 'neg' : 'pos'}>{percent(change)}</b>
            <span>BNB {price ? '$' + formatPrice(price) : '—'} · 24h</span>
          </>
        ) : busy ? (
          'Loading market…'
        ) : (
          'Price unavailable'
        )}
      </div>
      <div className="actions">
        <a className="btn" href="/funding">
          <ArrowUpRight size={17} />
          Fund perps
        </a>
        <a className="btn" href="/profile">
          <CircleUserRound size={17} />
          My Profile
        </a>
      </div>
    </section>
  )
}
