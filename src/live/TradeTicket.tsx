import { lots, sizeFraction } from './size'
import { marketLimit } from './market-limit'
import { devices } from './device'
import { useEffect, useRef, useState } from 'react'
import type { EIP1193Provider } from 'viem'
import type { Coin, Market } from '../markets/market'
import { Modal, Row } from '../ui'
import { LeverageControls } from './LeverageControls'
import type { TradingSnapshot } from './account'
import {
  reviewOrder,
  reviewCancel,
  submitOrder,
  checkOrder,
  orderError,
  type OrderTicket,
  type OrderResult,
} from './orders'
import './ticket.css'

type Props = {
  owner: string
  coin: Coin
  provider: EIP1193Provider
  account?: TradingSnapshot
  live?: Market
  reload: () => void
}
const positive = (text: string) => /^(0|[1-9]\d{0,14})(\.\d{1,12})?$/.test(text) && /[1-9]/.test(text)
const statuses: Record<OrderResult['state'], string> = {
  open: 'Resting order',
  filled: 'Filled',
  partial: 'Partial fill',
  unfilled: 'No fill',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
  unknown: 'Check order status',
}

export default function TradeTicket({ owner, coin, provider, account, reload, live }: Props) {
  const embedded = devices.has(provider)
  const [side, select] = useState<'buy' | 'sell'>()
  const [rawSize, quantity] = useState('')
  const [notional, asNotional] = useState(embedded)
  const [market, mode] = useState(devices.has(provider))
  const position = account?.positions?.find((p) => p.coin === coin)
  const [price, limit] = useState('')
  const [reduceOnly, reduce] = useState(false)
  const [tif, duration] = useState<'Gtc' | 'Ioc'>('Gtc')
  const [changingLeverage, lockLeverage] = useState(false)
  const [ticket, review] = useState<OrderTicket>()
  const [last, remember] = useState<OrderTicket>()
  const [result, show] = useState<OrderResult>()
  const [busy, working] = useState('')
  const [accepted, accept] = useState(false)
  const [now, tick] = useState(Date.now)
  const [error, report] = useState('')
  const gate = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (!ticket) return
    const interval = setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(interval)
  }, [ticket])
  const blocked = !!busy || changingLeverage || result?.state === 'unknown'
  const expiry = ticket ? Math.max(0, Math.ceil((ticket.expiresAt - now) / 1000)) : 0
  const cancel = ticket?.kind === 'cancel'
  const cancellable =
    account?.orders?.filter((o) => o.coin === coin && o.oid && o.kind === 'Limit' && !o.trigger) ?? []
  async function run(label: string, op: () => Promise<void>) {
    if (gate.current) return
    gate.current = true
    working(label)
    report('')
    try {
      await op()
    } catch (e) {
      if (mounted.current) report(orderError(e))
    } finally {
      gate.current = false
      if (mounted.current) working('')
    }
  }
  function prepare(oid?: string) {
    if (blocked || !account || ticket || (!oid && !side)) return
    void run('Checking order', async () => {
      const px = !oid && market ? await marketLimit(coin, side!) : price
      const t = oid
        ? await reviewCancel(provider, { owner, coin, oid })
        : await reviewOrder(provider, {
            owner,
            coin,
            side: side!,
            size: notional ? lots(rawSize, px, precision) : size,
            price: px,
            reduceOnly,
            tif: market ? 'Ioc' : tif,
          })
      if (!mounted.current) return
      tick(Date.now())
      accept(false)
      review(t)
    })
  }
  function clear() {
    if (!gate.current) {
      review(undefined)
      accept(false)
    }
  }
  function submit() {
    if (!ticket || !accepted || Date.now() >= ticket.expiresAt || blocked) return
    const confirmed = ticket
    void run(devices.has(provider) ? 'Submitting order' : 'Waiting for wallet', async () => {
      accept(false)
      let response: OrderResult
      try {
        response = await submitOrder(provider, confirmed, true)
      } catch (e) {
        review(undefined)
        throw e
      }
      if (!mounted.current) return
      remember(confirmed)
      show(response)
      review(undefined)
      reload()
      if (response.state !== 'rejected') {
        quantity('')
        limit('')
        select(undefined)
        reduce(false)
      }
    })
  }
  function lookup() {
    if (!last) return
    void run('Checking status', async () => {
      const update = await checkOrder(last)
      if (mounted.current) {
        show(update)
        reload()
      }
    })
  }
  const px = market ? live?.mark : positive(price) ? Number(price) : undefined
  const precision = live?.sizeDecimals
  const size = notional ? lots(rawSize, String(live?.mark), precision) : rawSize
  const available =
    side === 'sell'
      ? account?.short
      : side === 'buy'
        ? account?.long
        : account
          ? String(Math.min(Number(account.long), Number(account.short)))
          : undefined
  const lev = account?.leverage
  const max = reduceOnly
    ? position?.size
    : available && lev && px && precision !== undefined
      ? lots(String(Number(available) * lev.value), String(px), precision)
      : undefined
  const showScale =
    embedded &&
    max !== undefined &&
    Number(max) > 0 &&
    precision !== undefined &&
    Number.isInteger(precision) &&
    precision >= 0 &&
    precision <= 6
  return (
    <section className="order-entry">
      {embedded && (
        <div className="one-row">
          <h2>New order</h2>
          <span className="pos">Trading enabled</span>
        </div>
      )}
      <div className="line mode-row">
        {!embedded && (
          <h3>
            {coin} {market ? 'market' : 'limit'} order
          </h3>
        )}
        {embedded && lev && (
          <span className="leverage-label">
            {lev.mode} · {lev.value}×
          </span>
        )}
        {devices.has(provider) && (
          <div className="switch">
            {[true, false].map((m) => (
              <button
                type="button"
                key={String(m)}
                className={m === market ? 'selected' : ''}
                disabled={blocked}
                onClick={() => {
                  if (m !== market) {
                    quantity('')
                    asNotional(m)
                    mode(m)
                  }
                }}
              >
                {m ? 'Market' : 'Limit'}
              </button>
            ))}
          </div>
        )}
        {!market && (
          <label className="trade-duration">
            Time in force
            <select
              value={tif}
              disabled={blocked}
              onChange={(e) => duration(e.target.value === 'Ioc' ? 'Ioc' : 'Gtc')}
            >
              <option value="Gtc">Good until cancelled</option>
              <option value="Ioc">Immediate or cancel</option>
            </select>
          </label>
        )}
      </div>
      {market && (
        <p className="order-hint">
          {notional && 'Size is rounded down at the review price. '}Immediate fills only, up to 0.5% beyond
          the best price at review. Any remainder cancels.
        </p>
      )}
      {position && devices.has(provider) && (
        <button
          className="weak"
          disabled={blocked}
          onClick={() => {
            select(position.side === 'Long' ? 'sell' : 'buy')
            asNotional(false)
            quantity(position.size)
            reduce(true)
            mode(true)
          }}
        >
          Prepare close · {position.size} {coin}
        </button>
      )}
      {!market && tif === 'Ioc' && (
        <p>Set the most you’ll pay or the least you’ll accept. Any unfilled amount cancels immediately.</p>
      )}
      <div className="trade-inputs">
        <div className="switch" aria-label="Order side" role="group">
          {(['buy', 'sell'] as const).map((s) => (
            <button
              key={s}
              className={s === side ? 'selected' : ''}
              aria-pressed={s === side}
              type="button"
              disabled={blocked}
              onClick={() => select(s)}
            >
              {s === 'buy' ? (embedded ? 'Buy / Long' : 'Buy') : embedded ? 'Sell / Short' : 'Sell'}
            </button>
          ))}
        </div>
        {embedded && (
          <div className="one-row">
            Free margin <b>{available ?? '—'} USDT</b>
          </div>
        )}
        <label className="qty-input">
          Size ({notional ? 'USDT' : coin})
          <input
            value={rawSize}
            placeholder="0.00"
            autoComplete="off"
            inputMode="decimal"
            disabled={blocked}
            onChange={(e) => quantity(e.target.value)}
          />
        </label>
        {market && (
          <button
            type="button"
            className="link size-toggle"
            disabled={blocked}
            onClick={() => {
              quantity('')
              asNotional(!notional)
            }}
          >
            Size in {notional ? coin : 'USDT'}
          </button>
        )}
        {!market && (
          <label className="qty-input">
            Limit price (USDT)
            <input
              value={price}
              placeholder="0.00"
              autoComplete="off"
              inputMode="decimal"
              disabled={blocked}
              onChange={(e) => limit(e.target.value)}
            />
          </label>
        )}
        {showScale && (
          <div className="size-scale">
            {[0, 25, 50, 75, 100].map((n) => (
              <button
                key={n}
                type="button"
                disabled={blocked}
                onClick={() =>
                  quantity(sizeFraction(max, n, precision, notional ? String(live?.mark) : undefined))
                }
              >
                {n}%
              </button>
            ))}
          </div>
        )}
        {embedded && (
          <div className="order-estimate">
            <div className="one-row">
              {market ? 'Mark price' : 'Limit price'}{' '}
              <b>{px ? '$' + px.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—'}</b>
            </div>
            <div className="one-row">
              Initial margin{' '}
              <b>
                {px && positive(size) && lev && !reduceOnly
                  ? '≈ ' + ((Number(size) * px) / lev.value).toFixed(2) + ' USDT'
                  : '—'}
              </b>
            </div>
            <div className="one-row">
              Position size <b>{positive(size) ? (notional ? '≈ ' : '') + size + ' ' + coin : '—'}</b>
            </div>
          </div>
        )}
        <button
          className="primary"
          type="button"
          onClick={() => prepare()}
          disabled={blocked || !account || !side || !positive(size) || (!market && !positive(price))}
        >
          {embedded ? 'Continue to review' : 'Review order'}
        </button>
      </div>
      <div className={embedded ? 'order-options' : ''}>
        <label className="order-option">
          <input
            type="checkbox"
            checked={reduceOnly}
            disabled={blocked}
            onChange={(e) => reduce(e.target.checked)}
          />
          Reduce only
        </label>
        <LeverageControls
          owner={owner}
          coin={coin}
          provider={provider}
          reload={reload}
          disabled={!!busy || !!ticket || result?.state === 'unknown' || (!account && !changingLeverage)}
          lock={lockLeverage}
        />
      </div>
      {cancellable.map((o) => (
        <div className="line cancel-open" key={o.oid}>
          <span>
            {o.side} {o.remaining} {coin} at ${o.price} · #{o.oid}
          </span>
          <button type="button" className="weak" disabled={blocked} onClick={() => prepare(o.oid)}>
            Review cancellation
          </button>
        </div>
      ))}
      {busy && !ticket && <p role="status">{busy}…</p>}
      {error && !ticket && <p role="alert">{error}</p>}
      {result && last && (
        <div className="order-result" role="status">
          <strong>{statuses[result.state]}</strong>
          <p>{result.message}</p>
          {result.filled && (
            <p>
              Filled {result.filled} {last.coin}
              {result.avgPrice ? ' at $' + result.avgPrice : ''}
              {result.remaining && result.remaining !== '0'
                ? (last.tif === 'Ioc' ? ' · Unfilled ' : ' · Remaining ') + result.remaining
                : ''}
            </p>
          )}
          {(result.oid || result.cloid || last.cloid) && (
            <details open={!devices.has(provider) || result.state === 'unknown'}>
              <summary>Order IDs</summary>
              {result.oid && <code>Order #{result.oid}</code>}
              {(result.cloid || last.cloid) && <code>{result.cloid || last.cloid}</code>}
            </details>
          )}
          {result.state === 'unknown' && (
            <p>Check your orders and fills on Aster before placing another order.</p>
          )}
          {(result.oid || last.oid || last.cloid) && !['rejected', 'unfilled'].includes(result.state) && (
            <button type="button" className="link" disabled={!!busy || changingLeverage} onClick={lookup}>
              Check status
            </button>
          )}
        </div>
      )}
      {ticket && (
        <Modal
          title={cancel ? 'Review cancellation' : market ? 'Review market order' : 'Review limit order'}
          onClose={clear}
          busy={!!busy}
        >
          <div className="review-trade">
            <p>Aster · {ticket.coin}-USDT</p>
            {devices.has(provider) ? (
              <details>
                <summary>Trading address</summary>
                <code>{ticket.owner}</code>
              </details>
            ) : (
              <code>{ticket.owner}</code>
            )}
            <div className="summary">
              {ticket.oid && <Row name="Order">{ticket.oid}</Row>}
              <Row name="Side">
                {ticket.side === 'buy' ? 'Buy' : 'Sell'}
                {ticket.reduceOnly ? ' · Reduce only' : ''}
              </Row>
              <Row name={cancel ? 'Remaining' : 'Size'}>
                {ticket.size} {ticket.coin}
              </Row>
              <Row name="Limit price">${ticket.price}</Row>
              {!cancel && (
                <Row name="Time in force">
                  {ticket.tif === 'Ioc' ? 'Immediate or cancel' : 'Good until cancelled'}
                </Row>
              )}
              <Row name="Order value">${ticket.notional}</Row>
              <Row name="Margin">
                {ticket.leverage}× {ticket.marginMode}
              </Row>
              <Row name="Current position">
                {ticket.position} {ticket.coin}
              </Row>
            </div>
            <p>
              {cancel
                ? 'An order can fill before a cancellation reaches the exchange.'
                : ticket.tif === 'Ioc'
                  ? 'Only immediate fills at your limit or better can execute. Any unfilled amount cancels. Exchange fees apply. Leveraged positions can be liquidated.'
                  : 'This order stays open until filled or cancelled. It can fill immediately. Exchange fees apply. Leveraged positions can be liquidated.'}
            </p>
            <label className="order-option">
              <input
                type="checkbox"
                checked={accepted}
                disabled={!!busy || !expiry}
                onChange={(e) => accept(e.target.checked)}
              />
              {cancel
                ? 'Cancel the remaining amount on Aster.'
                : 'Place this order with real collateral on Aster.'}
            </label>
            <button
              className="primary full"
              type="button"
              disabled={!accepted || !!busy || !expiry}
              onClick={submit}
            >
              {busy
                ? busy + '…'
                : !expiry
                  ? 'Review expired'
                  : (cancel ? 'Sign cancellation' : 'Sign order') + ' · ' + expiry + 's'}
            </button>
            {!busy && (
              <button className="weak full" type="button" onClick={clear}>
                Go back
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  )
}
