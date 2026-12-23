import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Clock3,
  LogOut,
  ReceiptText,
  Wallet,
} from 'lucide-react'
import { CopyButton, Token } from '../ui'
import Balance from './Balance'
import { TradingSetup } from './TradingSetup'
import { useWallet } from './WalletSession'
import { usePrices } from './overview-feed'
import './dashboard.css'

export default function Profile() {
  const { connection, busy, connect, disconnect, hidden } = useWallet()
  const owner = connection?.owner
  const prices = usePrices(!!owner && !hidden)
  return (
    <main className="container profile">
      <div className="line page-heading">
        <h1>My Profile</h1>
        <a href="/app" className="link">
          Overview <ArrowUpRight size={15} />
        </a>
      </div>
      <div className="overview-grid profile-grid">
        <div className="profile-wallet">
          <a className="panel wallet-tools" style={{ padding: 20, marginBottom: 0 }} href="/private">
            <Wallet size={18} /> Private wallet &amp; backup <ChevronRight size={16} />
          </a>
          {owner ? (
            <Balance price={prices.data?.BNB.mark} />
          ) : (
            <section className="hero profile-connect">
              <h2>
                <Wallet size={17} /> BNB Smart Chain wallet
              </h2>
              <h3>{busy ? 'Connecting…' : 'Your BNB balance'}</h3>
              <p>Connect your wallet to see your balance and receive BNB on BNB Smart Chain.</p>
            </section>
          )}
          <section className="panel profile-details">
            <h2>Wallet details</h2>
            <dl>
              <div>
                <dt>Network</dt>
                <dd>
                  BNB Smart Chain <small>Chain ID 56</small>
                </dd>
              </div>
              <div>
                <dt>Address</dt>
                <dd>
                  {owner ? (
                    <>
                      <code>{owner}</code>
                      <CopyButton text={owner} />
                    </>
                  ) : (
                    'Not connected'
                  )}
                </dd>
              </div>
            </dl>
            {owner ? (
              <div className="profile-options">
                <button type="button" className="link" onClick={() => void connect(true)}>
                  <ArrowLeftRight size={15} /> Switch account
                </button>
                <button type="button" className="link" onClick={() => disconnect()}>
                  <LogOut size={15} /> Disconnect wallet
                </button>
              </div>
            ) : (
              <p>blindside reads your public balance through BNB Smart Chain’s RPC. No signature required.</p>
            )}
          </section>
        </div>
        <section className="panel site-route">
          <h2>Trading account</h2>
          <p>
            Choose a separate Aster account for perps. A public transfer can link it to your BNB Smart Chain
            wallet.
          </p>
          <TradingSetup source={owner} />
          <div className="route-pair">
            <div>
              <Token asset="BNB" size={32} />
              <span>
                <b>BNB</b>
                <small>BNB Smart Chain</small>
              </span>
            </div>
            <ArrowRight size={17} />
            <div>
              <Token asset="BNB" size={32} />
              <span>
                <b>BNB</b>
                <small>Aster Perps</small>
              </span>
            </div>
          </div>
          <a className="btn primary full" href="/funding">
            Fund perps <ArrowUpRight size={16} />
          </a>
          <div className="route-links">
            <a href="/activity">
              <Clock3 size={17} />
              Funding activity
              <ChevronRight size={16} />
            </a>
            <a href="/verify">
              <ReceiptText size={17} />
              Verify a payment
              <ChevronRight size={16} />
            </a>
          </div>
        </section>
      </div>
    </main>
  )
}
