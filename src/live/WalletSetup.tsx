import { useState } from 'react'
import { ShieldCheck, Download } from 'lucide-react'
import { Access, download } from '../privacy/Access'
import { actions } from './WalletHome'
import '../privacy/privacy.css'

export default function WalletSetup() {
  const [backup, verified] = useState('')
  const action = actions.find(([path]) => path === location.pathname)
  const [title, Icon, description] = action
    ? ([action[1], action[2], action[3]] as const)
    : (['Private wallet', ShieldCheck, ''] as const)
  if (location.hash)
    return (
      <main className="container pv-page">
        <section className="pv-card pv-stack">
          <h1>Link unavailable</h1>
          <p>No active vault can verify this link.</p>
          <a className="link" href="/private">
            Open private wallet
          </a>
        </section>
      </main>
    )
  return (
    <main className="container pv-page">
      {backup ? (
        <section className="pv-card pv-stack setup-result">
          <ShieldCheck size={32} />
          <h1>Backup verified</h1>
          <p role="status">
            Your passphrase unlocked this file. Your keys are locked again. Keep your encrypted file and
            passphrase separately.
          </p>
          <p>Private balances and payments will be available once the vault opens.</p>
          <button onClick={() => download(backup)}>
            <Download size={16} /> Download backup
          </button>
          <a className="btn primary" href="/app">
            Back to overview
          </a>
          <button className="link" onClick={() => verified('')}>
            Open another wallet
          </button>
        </section>
      ) : action ? (
        <section className="pv-card pv-stack setup-result">
          <div className="pv-mark">
            <Icon size={26} />
          </div>
          <h1>{title}</h1>
          <p>{description}</p>
          <p className="pv-notice">
            Private transfers are not yet available.{' '}
            {title === 'Fund perps'
              ? 'Public funding is available separately.'
              : 'You can set up your wallet and verify your backup now.'}
          </p>
          <a className="btn primary" href="/private">
            Set up or restore wallet
          </a>
          {title === 'Receive' && (
            <a className="btn" href="/profile">
              Receive public BNB
            </a>
          )}
          {title === 'Fund perps' && (
            <a className="btn" href="/funding">
              Use public funding
            </a>
          )}
          {title === 'Withdraw' && (
            <a className="btn" href="/funding?direction=return">
              Withdraw to BNB Smart Chain
            </a>
          )}
          <a className="link" href="/app">
            Back to overview
          </a>
        </section>
      ) : (
        <Access
          verificationOnly
          hint="You can verify your backup now. Deposits and payments are unavailable until the vault opens."
          unlock={(seed, raw) => {
            seed.fill(0)
            verified(raw)
          }}
        />
      )}
    </main>
  )
}
