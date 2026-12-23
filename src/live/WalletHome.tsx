import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  LockKeyhole,
  Shield,
  Wallet,
  ChartCandlestick,
} from 'lucide-react'
import './wallet-home.css'

export const actions = [
  [
    '/shield',
    'Shield',
    Shield,
    'Move BNB or a listed token into your private balance. The deposit amount and wallet are public.',
  ],
  [
    '/send',
    'Send',
    ArrowUpRight,
    'Pay a blindside address, a registered wallet or a payment link. Share a receipt showing the recipient and amount.',
  ],
  [
    '/receive',
    'Receive',
    ArrowDownLeft,
    'Create a private address or a payment link for a specific asset. You can include an amount.',
  ],
  [
    '/withdraw',
    'Withdraw',
    Wallet,
    'Move private funds to a public wallet. Review the exit fee and the amount the recipient will receive.',
  ],
  [
    '/fund-perps',
    'Fund perps',
    ChartCandlestick,
    'Withdraw private BNB to a separate BNB Smart Chain wallet, then deposit BNB into Aster. The transfer links both addresses.',
  ],
] as const

export function WalletHome() {
  return (
    <section className="panel wallet-home">
      <div className="wallet-caption">
        <LockKeyhole size={17} /> Private balance
      </div>
      <a className="wallet-entry" href="/private">
        {import.meta.env.STEALTH_PRIVATE ? 'Unlock wallet' : 'Wallet setup'} <ChevronRight size={24} />
      </a>
      <p>
        {import.meta.env.STEALTH_PRIVATE
          ? 'Unlock to view your balance and receipts.'
          : 'Create or restore your wallet. Private transfers are unavailable until the vault opens.'}
      </p>
      <div className="wallet-actions">
        {actions.slice(0, 4).map(([path, title, Icon]) => (
          <a key={path} href={path}>
            <Icon size={18} />
            {title}
          </a>
        ))}
      </div>
    </section>
  )
}
