import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  X,
  ArrowDownLeft,
  ArrowUpRight,
  Shield,
  Send,
  CandlestickChart,
  Wallet,
  ArrowLeftRight,
  ChartNoAxesCombined,
} from 'lucide-react'
import type { Asset, EventKind } from './ledger'
import type { Coin, Market } from './markets'

export const eventIcons = {
  Shield,
  Send,
  Receive: ArrowDownLeft,
  Withdraw: ArrowUpRight,
  Fund: CandlestickChart,
  Return: ArrowLeftRight,
  Open: ChartNoAxesCombined,
  Close: Wallet,
}
export const eventNames: Record<EventKind, string> = {
  Shield: 'Shielded',
  Send: 'Sent',
  Receive: 'Received',
  Withdraw: 'Withdrawn',
  Fund: 'Funded perps',
  Return: 'Returned from perps',
  Open: 'Opened position',
  Close: 'Closed position',
}
export function Token({ asset, size = 34 }: { asset: Asset | Coin; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="coin">
      <circle
        cx="20"
        cy="20"
        r="20"
        fill={
          {
            BNB: '#f3ba2f',
            ASTER: '#161317',
            ETH: '#647eec',
            USDC: '#2775ca',
            BTC: '#f7931a',
            SOL: '#17212b',
          }[asset]
        }
      />
      {asset === 'BNB' && (
        <path
          fill="#fff"
          d="M20 5l9 9-3.5 3.5L20 12l-5.5 5.5L11 14zm0 30l-9-9 3.5-3.5L20 28l5.5-5.5L29 26zM5 20l4-4 4 4-4 4zm11 0 4-4 4 4-4 4zm11 0 4-4 4 4-4 4z"
        />
      )}
      {asset === 'ASTER' && (
        <path d="M20 6v28M6 20h28M10 10l20 20M10 30l20-20" stroke="#f7d3b5" strokeWidth="4" />
      )}
      {asset === 'USDC' && (
        <g stroke="#fff" strokeWidth="2" strokeLinecap="round" fill="none">
          <path d="M14 8a13.4 13.4 0 0 0 0 24M26 8a13.4 13.4 0 0 1 0 24M24.5 16.3c-1-4.6-9-4.2-9.1.3-.2 4.6 9.5 2 9.2 7.1-.3 4.4-8.3 4.6-9.5-.2M20 11v2M20 27v2" />
        </g>
      )}
      {asset === 'ETH' && (
        <g fill="white">
          <path d="m20 5-9 15 9 5 9-5Z" />
          <path d="m20 27-9-5 9 13 9-13Z" />
          <path d="M20 5v20l9-5Zm0 22v8l9-13Z" fill="#b1c0fa" />
          <path d="m11 20 9-4 9 4-9 5Z" fill="#8194da" opacity=".54" />
        </g>
      )}
      {asset === 'BTC' && (
        <g transform="rotate(14 20 20)" stroke="white" fill="none">
          <path d="M12 12h10c7 0 7 8 0 8h-6m5 0c9 0 9 8 1 8H12m4-16v16" strokeWidth="3.2" />
          <path d="M18 7v4m4-4v4m-4 18v4m4-4v4" strokeWidth="2" />
        </g>
      )}
      {asset === 'SOL' &&
        [0, 1, 2].map((i) => (
          <path
            key={i}
            d={'M9 ' + (15 + i * 7) + 'h18l4-4H13Z'}
            fill={['#30e6c1', '#72a1e9', '#aa6eee'][i]}
          />
        ))}
    </svg>
  )
}
export function NetworkIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="m1 11 9-9h12l-4 4H9l-5 5Zm21-2-4 4h-8l-5 5H1l9-9Zm1 6-8 7H3l4-4h8l3-3Z" />
    </svg>
  )
}
export function Modal({
  title,
  onClose,
  children,
  busy = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) onClose()
      }}
      aria-label={title}
    >
      <div className="dialog-body">
        <div className="line dialog-title">
          <h2>{title}</h2>
          <button type="button" className="icon" aria-label="Close" disabled={busy} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function CopyButton({
  text,
  label = '',
  className = 'icon',
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      aria-label={label || 'Copy'}
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1800)
        } catch {
          window.prompt('Copy this text', text)
        }
      }}
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
      {label && (copied ? 'Copied' : label)}
    </button>
  )
}
export function PairSelect({
  market,
  onCoin,
  coins,
}: {
  market: Pick<Market, 'coin'>
  onCoin: (c: Coin) => void
  coins: readonly Coin[]
}) {
  return (
    <label className="pair">
      <Token asset={market.coin} size={27} />
      {market.coin}-USDT
      <ChevronDown size={16} />
      <select aria-label="Perps market" value={market.coin} onChange={(e) => onCoin(e.target.value as Coin)}>
        {coins.map((c) => (
          <option key={c} value={c}>
            {c}-USDT
          </option>
        ))}
      </select>
    </label>
  )
}
export function Status({ market }: { market: Market }) {
  return (
    <span className={'status ' + market.status}>
      <i />
      {market.status === 'live' ? 'Live' : market.status === 'stale' ? 'Stale' : 'Sample'}
    </span>
  )
}
export function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="line detail">
      <span>{name}</span>
      <b>{children}</b>
    </div>
  )
}
