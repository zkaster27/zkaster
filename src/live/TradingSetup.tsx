import { useRef, useState } from 'react'
import { ArrowRight, ChevronRight, UserRoundPlus, Wallet } from 'lucide-react'
import { CopyButton, Modal } from '../ui'
import type { Coin } from '../markets/market'
import { clearTradingTarget, saveTradingTarget, useTradingTarget } from './trading-target'
import { injectedWallet, selectWallet, selectionError } from './wallet-choice'

export function TradingSetup({ source, coin = 'BNB' }: { source?: string; coin?: Coin }) {
  const selected = useTradingTarget()
  const [open, show] = useState(false)
  const [fresh, create] = useState(false)
  const [busy, request] = useState('')
  const [error, report] = useState('')
  const gate = useRef(false)
  const isSame = selected && source?.toLowerCase() === selected.address.toLowerCase()
  async function choose(picker: boolean) {
    if (gate.current) return
    gate.current = true
    report('')
    request(picker ? 'Choose an account in your wallet…' : 'Checking the selected account…')
    try {
      const account = await selectWallet(injectedWallet(), picker)
      if (account.toLowerCase() === source?.toLowerCase()) {
        report('This account is your BNB Smart Chain wallet. Choose a different one for trading.')
        return
      }
      try {
        saveTradingTarget(account, coin)
      } catch {
        report('This browser cannot remember an address. Connect the trading wallet directly in Funding.')
        return
      }
      show(false)
    } catch (error) {
      report(selectionError(error))
    } finally {
      request('')
      gate.current = false
    }
  }
  return (
    <>
      {selected ? (
        <div className="target-preview">
          <div className="line">
            <strong>Trading recipient</strong>
            <button type="button" className="link" onClick={clearTradingTarget}>
              Forget
            </button>
          </div>
          <div className="target-id">
            <code>{selected.address}</code>
            <CopyButton text={selected.address} label="Copy" className="link" />
          </div>
          <p>
            {isSame
              ? 'This wallet will fund its own Aster account. You can switch paying wallets in Funding.'
              : 'Switch back to your BNB wallet before reviewing your deposit.'}
          </p>
          <a className="link" href={'/perps?external&market=' + selected.coin + '#trade'}>
            Open trading account <ChevronRight size={14} />
          </a>
        </div>
      ) : (
        <button
          type="button"
          className="target-choose"
          onClick={() => {
            report('')
            show(true)
          }}
        >
          <span>
            <UserRoundPlus size={17} />
            Choose a trading account
          </span>
          <ChevronRight size={16} />
        </button>
      )}
      {open && (
        <Modal title="Trading account" onClose={() => show(false)} busy={!!busy}>
          <div className="target-setup">
            <p>
              Choose a separate account for perps. Public transfers can still link it to your funding wallet.
            </p>
            <div className="target-mode" role="group" aria-label="Trading account setup">
              <button type="button" disabled={!!busy} aria-pressed={!fresh} onClick={() => create(false)}>
                Existing account
              </button>
              <button type="button" disabled={!!busy} aria-pressed={fresh} onClick={() => create(true)}>
                New account
              </button>
            </div>
            {fresh ? (
              <p>
                Choose <b>Add account</b> in your wallet, create an EVM account and follow the backup
                instructions. Select the new account below.
              </p>
            ) : (
              <p>Select your Aster account. Avoid exchange deposit addresses and API wallets.</p>
            )}
            <p>
              This tab keeps the public address for 15 minutes. Choosing an account requires no signature or
              payment.
            </p>
            {error && <p role="alert">{error}</p>}
            {busy && <p role="status">{busy}</p>}
            <button
              type="button"
              className="primary full"
              disabled={!!busy}
              onClick={() => void choose(true)}
            >
              <Wallet size={16} />
              Choose in wallet
            </button>
            <button type="button" className="weak full" disabled={!!busy} onClick={() => void choose(false)}>
              Use current account
            </button>
            <a className="link" href={'/perps?external&market=' + coin + '#trade'}>
              Open perps <ArrowRight size={14} />
            </a>
          </div>
        </Modal>
      )}
    </>
  )
}
