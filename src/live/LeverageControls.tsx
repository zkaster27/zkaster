import { useEffect, useRef, useState } from 'react'
import type { EIP1193Provider } from 'viem'
import type { Coin } from '../markets/market'
import { Modal, Row } from '../ui'
import { orderError } from './trading-venue'
import {
  readLeverage,
  reviewLeverage,
  submitLeverage,
  checkLeverage,
  type LeverageReview,
  type LeverageState,
  type LeverageResult,
} from './leverage'
import './execution.css'

type Props = {
  owner: string
  coin: Coin
  provider: EIP1193Provider
  disabled: boolean
  lock: (active: boolean) => void
  reload: () => void
}
export function LeverageControls({ owner, coin, provider, disabled, lock, reload }: Props) {
  const [shown, setShown] = useState<LeverageState>()
  const [ticket, setTicket] = useState<LeverageReview>()
  const [last, setLast] = useState<LeverageReview>()
  const [result, setResult] = useState<LeverageResult>()
  const [raw, setRaw] = useState('')
  const [consent, agree] = useState(false)
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  const [now, tick] = useState(Date.now)
  const gate = useRef(false),
    mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (!ticket) return
    const timer = setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(timer)
  }, [ticket])
  const unknown = result?.state === 'unknown'
  const ready =
    !!shown && /^[1-9]\d{0,3}$/.test(raw) && Number(raw) <= shown.maximum && Number(raw) !== shown.current
  const expired = !!ticket && now >= ticket.expiresAt
  function close() {
    if (gate.current) return
    setTicket(undefined)
    agree(false)
    lock(false)
  }
  async function run(action: 'read' | 'review' | 'submit' | 'check') {
    if (gate.current || (disabled && action !== 'check') || (unknown && action !== 'check')) return
    gate.current = true
    working(true)
    lock(true)
    report('')
    let hold = unknown
    try {
      if (action === 'read') {
        const current = await readLeverage(provider, { owner, coin })
        if (!mounted.current) return
        setShown(current)
        setResult(undefined)
        setRaw('')
      } else if (action === 'review' && ready && shown) {
        const review = await reviewLeverage(provider, shown, Number(raw))
        if (!mounted.current) return
        tick(Date.now())
        setTicket(review)
        agree(false)
        hold = true
      } else if ((action === 'submit' && ticket && consent && !expired) || (action === 'check' && last)) {
        const used = action === 'submit' ? ticket! : last!
        const outcome =
          action === 'submit'
            ? await submitLeverage(provider, used, true)
            : await checkLeverage(provider, used)
        if (!mounted.current) return
        setLast(used)
        setTicket(undefined)
        setResult(outcome)
        setShown(undefined)
        hold = outcome.state === 'unknown'
        reload()
      }
    } catch (error) {
      if (!mounted.current) return
      setTicket(undefined)
      setShown(undefined)
      report(orderError(error))
    } finally {
      gate.current = false
      if (mounted.current) {
        working(false)
        lock(hold)
      }
    }
  }
  return (
    <div className="trade-leverage">
      {unknown ? (
        <button type="button" className="link" disabled={busy} onClick={() => void run('check')}>
          Check leverage
        </button>
      ) : !shown ? (
        <button type="button" className="link" disabled={busy || disabled} onClick={() => void run('read')}>
          Change leverage
        </button>
      ) : (
        <div className="leverage-edit">
          <span>
            {coin} · {shown.current}× {shown.mode} · Max {shown.maximum}×
          </span>
          <label>
            New leverage
            <input
              inputMode="numeric"
              autoComplete="off"
              value={raw}
              disabled={busy || disabled}
              onChange={(event) => setRaw(event.target.value)}
              placeholder={'1–' + shown.maximum}
            />
          </label>
          <button
            className="weak"
            type="button"
            disabled={busy || disabled || !ready}
            onClick={() => void run('review')}
          >
            Review leverage
          </button>
          <button type="button" className="link" disabled={busy} onClick={() => setShown(undefined)}>
            Close
          </button>
        </div>
      )}
      {busy && !ticket && <small role="status">Checking leverage…</small>}
      {result && <p role="status">{result.message}</p>}
      {error && <p role="alert">{error}</p>}
      {ticket && (
        <Modal title="Change leverage" busy={busy} onClose={close}>
          <div className="review-trade">
            <code>{ticket.owner}</code>
            <div className="summary">
              <Row name="Market">{ticket.coin}-USDT</Row>
              <Row name="Margin mode">{ticket.mode}</Row>
              <Row name="Current leverage">{ticket.current}×</Row>
              <Row name="New leverage">{ticket.next}×</Row>
              <Row name="Current position">
                {ticket.position} {ticket.coin}
              </Row>
            </div>
            <p>
              Changing leverage can change your margin requirement. Leveraged positions can be liquidated.
              This update places no order.
            </p>
            <label className="order-option">
              <input
                type="checkbox"
                disabled={busy || expired}
                checked={consent}
                onChange={(e) => agree(e.target.checked)}
              />
              Change {ticket.coin} to {ticket.next}× and keep {ticket.mode} margin.
            </label>
            <button
              type="button"
              className="primary full"
              disabled={!consent || busy || expired || disabled}
              onClick={() => void run('submit')}
            >
              {busy ? 'Checking wallet…' : expired ? 'Review expired' : 'Sign leverage update'}
            </button>
            {!busy && (
              <button type="button" className="weak full" onClick={close}>
                Go back
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
