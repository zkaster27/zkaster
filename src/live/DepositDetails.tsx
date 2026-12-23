import { useState } from 'react'
import { confirmDeposit, type Receipt } from './aster-deposit'
export function DepositDetails({ item }: { item: Receipt }) {
  const [status, show] = useState('')
  async function check() {
    show('Checking…')
    try {
      show((await confirmDeposit(item)) ? 'Confirmed on BNB Smart Chain' : 'Transaction reverted')
    } catch {
      show('Confirmation unavailable. Check again later.')
    }
  }
  return (
    <details className="deposit-details">
      <summary>
        {item.amount} BNB · {new Date(item.at).toLocaleString()}
      </summary>
      <div>
        Recipient<code>{item.recipient}</code>
      </div>
      <div>
        Transaction<code>{item.hash}</code>
      </div>
      <button className="link" disabled={status === 'Checking…'} onClick={check}>
        Check transaction
      </button>
      <small>{status}</small>
    </details>
  )
}
