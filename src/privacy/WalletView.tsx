import { Balances, entered } from '../account/Balances'
import { RecentList } from '../account/Recent'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  X,
  ShieldOff,
  ArrowDown,
  ArrowDownLeft,
  ArrowUpRight,
  Combine,
  Download,
  Lock,
  RefreshCw,
  Shield,
  Wallet,
  ChartCandlestick,
} from 'lucide-react'
import { CopyButton, Modal, Row } from '../ui'
import { download } from './Access'
import { accountKeys } from './keys'
import { Receive, Share } from './Receive'
import FundPerps from './FundPerps'
import { checkRate, getRelease, reader, type Release, type VaultInfo } from './release'
import { scan, type Snapshot } from './scan'
import { mergeValue, plan, spendable, type Operation } from './planning'
import { pretty, privateAddress, quantity, readPayment, receiptLink, validHash } from './links'
import {
  approve,
  broadcast,
  buildPayment,
  confirmedTransaction,
  exitValue,
  findTransaction,
  grossFor,
  tokenAllowance,
} from './transactions'
import { connect, lookup, publicAddress, relayTransaction, type Payer } from './service'
import { readHistory, writeHistory, type Entry } from './journal'
import { resolveFunding, reserveFunding, recordFunding } from './funding'
import type { Funding, Request } from './Privacy'
import type { Address } from 'viem'

type Props = {
  unified?: Pick<ReturnType<typeof import('../live/WalletSession').useWallet>, 'connection' | 'onSignIn'> & {
    minutes: number
    afterShield?: string
    continueDeposit?: (id: string) => void
  }
  v: VaultInfo
  release: Release
  session: { seed: Uint8Array; raw: string }
  fund?: Funding
  request?: Request
  select: (v: VaultInfo) => void
  lock: () => void
  startFunding: (next: Funding) => void
}
type Review = {
  kind: Operation
  amount: bigint
  target: string
  submitter: Address
  payer?: Payer
  count: number
  left: bigint
  approval?: bigint
  until?: number
  lookup?: string
}
type Tab = Operation | 'Receive' | 'Fund perps'
const tabs = [
  ['Receive', ArrowDownLeft],
  ['Shield', Shield],
  ['Send', ArrowUpRight],
  ['Withdraw', Wallet],
] as const
const short = (s: string) => s.slice(0, 7) + '…' + s.slice(-6)
const message = (e: unknown) =>
  e instanceof Error && e.constructor === Error && e.message.length < 190 && !/[{}\n]/.test(e.message)
    ? e.message
    : 'Could not verify the request. Check the wallet and connection.'
const receiptUrl = (v: VaultInfo, e: Entry) =>
  e.hash && e.disclosure && e.confirmed ? receiptLink(v, { ...e.disclosure, tx: e.hash }) : ''

export function WalletView({
  v,
  release,
  session,
  select,
  lock,
  fund,
  request,
  startFunding,
  unified,
}: Props) {
  const keys = useMemo(() => accountKeys(session.seed, v), [session.seed, v])
  const abort = useRef(new AbortController())
  const [snapshot, display] = useState<Snapshot>()
  const [progress, advance] = useState('')
  const firstDeposit =
    !!unified && location.pathname === '/shield' && new URLSearchParams(location.search).has('setup')
  const initial: Tab =
    location.pathname === '/shield'
      ? 'Shield'
      : location.pathname === '/send'
        ? 'Send'
        : location.pathname === '/withdraw'
          ? 'Withdraw'
          : location.pathname === '/fund-perps'
            ? 'Fund perps'
            : 'Receive'
  const [tab, setTab] = useState<Tab>(fund ? 'Withdraw' : request ? 'Send' : initial)
  const [amount, setAmount] = useState(fund ? pretty(v, grossFor(v, fund.net)) : (request?.amount ?? ''))
  const [target, setTarget] = useState(fund?.to ?? request?.link ?? '')
  const [payer, attach] = useState<Payer | undefined>(
    unified?.connection
      ? { address: publicAddress(unified.connection.owner), provider: unified.connection.provider }
      : undefined,
  )
  const [publicBnb, showBnb] = useState<bigint>()
  useEffect(() => {
    let valid = true
    showBnb(undefined)
    if (unified && payer && !v.asset.address)
      void reader
        .getBalance({ address: payer.address })
        .then((n) => {
          if (valid) showBnb(n)
        })
        .catch(() => {})
    return () => {
      valid = false
    }
  }, [payer, v, snapshot])
  const [direct, optIn] = useState(false)
  const [review, preview] = useState<Review>()
  const [checked, confirm] = useState(false)
  const [busy, status] = useState('')
  const gate = useRef(false)
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const [history, update] = useState(() => readHistory(v, keys))
  const journal = useRef(history)
  const [manual, inputHash] = useState('')
  const [saved, stored] = useState(true)
  const [copy, share] = useState('')
  const relayEnabled = (release.relay || release.relayBusy) && !!release.relayAddress
  const canFund = relayEnabled && !v.asset.address && v.asset.symbol === 'BNB'
  const fundingUrl = fund ? '/funding#transfer=' + fund.id : '/funding'
  const pending = history.find((e) => !e.confirmed)
  const symbol = v.asset.symbol
  const fmt = (n: bigint) => pretty(v, n) + ' ' + symbol
  const pinned = !!(request || fund)
  const afterShield =
    tab === 'Shield' && notice.startsWith('Shield confirmed') ? unified?.afterShield : undefined
  const sponsored = tab !== 'Shield' && relayEnabled && !direct
  const directory = tab === 'Send' && release.directory && target.startsWith('0x')
  let requested = ''
  if (tab === 'Send' && target.startsWith(location.origin + '/private#pay=')) {
    try {
      requested = readPayment(v, target).amount
    } catch {
      /* Show validation on review. */
    }
  }
  const exit = (() => {
    try {
      return tab === 'Withdraw' && amount ? exitValue(v, quantity(v, amount)) : undefined
    } catch {
      return
    }
  })()

  async function run(title: string, op: () => Promise<void>) {
    if (gate.current || abort.current.signal.aborted) return
    gate.current = true
    report('')
    notify('')
    status(title)
    try {
      await op()
    } catch (e) {
      if (!abort.current.signal.aborted) report(message(e))
    } finally {
      gate.current = false
      status('')
      advance('')
    }
  }
  async function refresh(full = false) {
    status(unified ? 'Checking balance' : 'Scanning encrypted notes')
    const next = await scan(
      v,
      keys,
      (done, total) => advance(total ? done + ' / ' + total : ''),
      abort.current.signal,
      full,
    )
    display(next)
    advance('')
    return next
  }
  useEffect(() => {
    const controller = abort.current
    void run('Scanning encrypted notes', async () => {
      await refresh()
    })
    return () => {
      controller.abort()
      keys.view.fill(0)
    }
  }, [keys])
  useEffect(() => {
    if (!payer) return
    const disconnect = () => {
      attach(undefined)
      optIn(false)
      preview(undefined)
      confirm(false)
    }
    const provider = payer.provider
    provider.on?.('accountsChanged', disconnect)
    provider.on?.('chainChanged', disconnect)
    provider.on?.('disconnect', disconnect)
    return () => {
      provider.removeListener?.('accountsChanged', disconnect)
      provider.removeListener?.('chainChanged', disconnect)
      provider.removeListener?.('disconnect', disconnect)
    }
  }, [payer])
  function remember(entries: Entry[]) {
    journal.current = entries.slice(0, 50)
    update(journal.current)
    stored(writeHistory(v, keys, journal.current))
  }
  function replace(entry: Entry) {
    remember([entry, ...journal.current.filter((e) => e.data !== entry.data)])
  }
  function change(t: Tab) {
    if (busy || pinned) return
    setTab(t)
    setAmount('')
    setTarget('')
    optIn(false)
    report('')
    notify('')
    share('')
  }
  const connectPayer = () => {
    void run('Connecting wallet', async () => {
      const wallet = await connect()
      attach(wallet)
      unified?.onSignIn({ provider: wallet.provider, owner: wallet.address })
    })
  }
  function onReady(id: string) {
    void run('Checking receiving wallet', async () => {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw Error('Invalid funding request.')
      const details = await resolveFunding(id)
      if (
        details.vault.toLowerCase() !== v.address.toLowerCase() ||
        details.net <= 0n ||
        !Number.isSafeInteger(details.expiresAt) ||
        details.expiresAt <= Date.now()
      )
        throw Error('Check the funding request before continuing.')
      publicAddress(details.to)
      grossFor(v, details.net)
      abort.current.signal.throwIfAborted()
      startFunding({ ...details, id })
    })
  }
  async function fundingCheck() {
    if (!fund) return
    const active = await resolveFunding(fund.id)
    if (
      active.net !== fund.net ||
      active.to.toLowerCase() !== fund.to.toLowerCase() ||
      active.vault.toLowerCase() !== v.address.toLowerCase() ||
      !Number.isSafeInteger(active.expiresAt) ||
      Date.now() >= Math.min(active.expiresAt, fund.expiresAt)
    )
      throw Error('This funding request changed or expired. Return to Funding to check the order.')
  }
  async function buildReview() {
    if (tab === 'Receive' || tab === 'Fund perps' || pending) return
    if (fund && !sponsored) throw Error('Funding needs an available relay.')
    if (sponsored) {
      const active = await getRelease()
      if (active.relayBusy) throw Error('The relay is confirming another payment. Try again shortly.')
      if (!active.relay || active.relayAddress !== release.relayAddress)
        throw Error('Relay unavailable. No transaction was sent.')
    }
    const wallet = sponsored ? undefined : payer
    const submitter = wallet?.address ?? (sponsored ? release.relayAddress : undefined)
    if (!submitter || (!sponsored && tab !== 'Shield' && !direct))
      throw Error('Choose a gas payer before reviewing.')
    const s = await refresh()
    let to = target.trim(),
      until: number | undefined
    const n = tab === 'Merge' ? mergeValue(s) : quantity(v, amount)
    if (tab === 'Send') {
      if (directory) to = await lookup(v, to)
      else {
        const payment = readPayment(v, to)
        if (payment.amount && quantity(v, payment.amount) !== n)
          throw Error('Use the amount specified in the payment request.')
        to = payment.to
        until = payment.until
      }
    } else if (tab === 'Withdraw') {
      await checkRate(v)
      to = publicAddress(to)
      if ([v.address, v.asset.address, v.verifier].some((a) => a?.toLowerCase() === to.toLowerCase()))
        throw Error('Choose a recipient outside the vault contracts.')
      if (fund) {
        await fundingCheck()
        if (n !== grossFor(v, fund.net) || to.toLowerCase() !== fund.to.toLowerCase())
          throw Error('Funding details changed.')
      }
    }
    const p = plan(s, tab, n, to)
    const approval = tab === 'Shield' && wallet ? await tokenAllowance(v, wallet, n) : undefined
    confirm(false)
    preview({
      kind: tab,
      target: to,
      amount: n,
      submitter,
      payer: wallet,
      count: Number(!!p.input) + Number(!!p.input2),
      left: p.left,
      until,
      lookup: directory ? target : undefined,
      approval,
    })
  }
  function clearReview() {
    preview(undefined)
    confirm(false)
  }
  async function settle(entry: Entry, wait: boolean) {
    if (!entry.hash) throw Error('Enter the original transaction hash.')
    const hash = entry.hash
    status(unified ? 'Confirming transaction' : 'Checking vault transaction')
    try {
      if (wait) await reader.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 65000 })
      await confirmedTransaction(v, hash, entry.data)
    } catch {
      throw Error(
        'Payment unconfirmed. Check the original transaction and refresh before taking any further action.',
      )
    }
    const complete = { ...entry, confirmed: true }
    replace(complete)
    share(receiptUrl(v, complete))
    inputHash('')
    if (!pinned) {
      setAmount('')
      setTarget('')
    }
    notify(
      (unified && entry.kind === 'Withdraw' ? 'Unshield' : entry.kind) +
        ' confirmed · ' +
        fmt(BigInt(entry.amount)),
    )
    if (entry.fundingId) {
      try {
        await recordFunding(entry.fundingId, hash)
        notify('Payout confirmed. Connect your receiving wallet to review the Aster deposit.')
      } catch {
        notify('Vault payout confirmed. Keep the transaction hash and check Funding. Do not pay again.')
      }
    }
    await refresh()
  }
  async function send() {
    if (!review || !checked || pending) return
    const t = review
    confirm(false)
    const signal = abort.current.signal
    if (t.approval !== undefined && t.payer) {
      try {
        await approve(v, t.payer, t.amount, t.approval, signal)
        notify('Token allowance updated. Review the deposit before shielding.')
      } catch {
        throw Error('Approval not confirmed. Check the token allowance before proceeding.')
      } finally {
        clearReview()
      }
      return
    }
    clearReview()
    await fundingCheck()
    const latest = await refresh()
    const p = plan(latest, t.kind, t.amount, t.target)
    if (p.left !== t.left || Number(!!p.input) + Number(!!p.input2) !== t.count)
      throw Error('Available notes changed. Review the transaction again.')
    status(unified ? 'Preparing transaction' : 'Creating proof in your browser')
    const ready = await buildPayment(v, latest, keys, t.kind, t.amount, t.target, t.submitter, signal)
    const entry: Entry = {
      kind: t.kind,
      amount: String(t.amount),
      data: ready.data,
      time: Date.now(),
      fromBlock: String(latest.block),
      relayed: !t.payer,
      disclosure: ready.disclosure,
      fundingId: fund?.id,
      forPerps: t.kind === 'Withdraw' && !!fund,
    }
    let sending = false
    status(unified ? 'Preparing transaction' : t.payer ? 'Checking wallet and gas' : 'Checking relay')
    let hash
    try {
      hash = await broadcast(
        v,
        ready,
        t.payer,
        release.relayAddress,
        async () => {
          if (t.until && Date.now() >= t.until) throw Error('The payment request expired.')
          if (t.lookup && (await lookup(v, t.lookup)) !== t.target)
            throw Error('Directory recipient changed. Review again.')
          if (!t.payer) {
            const active = await getRelease()
            if (active.relayBusy)
              throw Error('The relay is busy. Nothing was submitted. Review again shortly.')
            if (!active.relay || active.relayAddress?.toLowerCase() !== t.submitter.toLowerCase())
              throw Error('Relay unavailable. No transaction was sent.')
          }
          if (t.until && Date.now() >= t.until) throw Error('The payment request expired.')
          signal.throwIfAborted()
          if (fund) {
            await fundingCheck()
            signal.throwIfAborted()
            await reserveFunding(fund.id)
          }
          signal.throwIfAborted()
          sending = true
          replace(entry)
          status(
            t.payer
              ? 'Confirm in your wallet'
              : unified
                ? 'Submitting transaction'
                : 'Submitting proof to the relay',
          )
        },
        signal,
      )
    } catch (e) {
      if (!sending) throw e
      if (t.payer && !fund && (e as { code?: number })?.code === 4001) {
        remember(journal.current.filter((row) => row.data !== entry.data))
        throw Error('The wallet declined this transaction.')
      }
      throw Error('Submission uncertain. Check the original payment before doing anything else.')
    }
    const submitted = { ...entry, hash }
    replace(submitted)
    await settle(submitted, true)
  }
  const completed =
    pinned &&
    history.some(
      (e) =>
        e.confirmed &&
        (fund
          ? e.fundingId === fund.id
          : e.kind === 'Send' &&
            e.disclosure &&
            request?.link.includes(e.disclosure.recipient) &&
            (!request.amount || BigInt(e.amount) === quantity(v, request.amount))),
    )
  const readyToReview =
    !!snapshot && !pending && !busy && (sponsored || (!!payer && (tab === 'Shield' || direct)))
  const callLabel =
    tab === 'Merge' ? 'combine' : unified && tab === 'Withdraw' ? 'unshield' : tab.toLowerCase()
  const inputValue = entered(v, amount)
  const shownError = error && <p role="alert">{error}</p>
  return (
    <>
      {!unified && (
        <div className="pv-title">
          <h1>{unified ? (tab === 'Withdraw' ? 'Unshield' : tab) : 'Private wallet'}</h1>
          <div className="pv-buttons">
            <button className="link" disabled={!!busy} onClick={() => download(session.raw)}>
              <Download size={16} />
              Backup
            </button>
            <button className="weak" disabled={!!busy} onClick={lock}>
              <Lock size={15} />
              Lock wallet
            </button>
          </div>
        </div>
      )}
      <div
        className={
          unified ? 'account-form' + (firstDeposit ? ' deposit-setup' : ' wallet-grid') : 'pv-layout'
        }
      >
        {unified && !firstDeposit && (
          <aside className="one-stack">
            <Balances
              v={v}
              tab={tab}
              amount={amount}
              pub={publicBnb}
              privateTotal={snapshot?.total}
              ownPayout={!!payer && payer.address.toLowerCase() === target.toLowerCase()}
            />
            <RecentList entries={history} v={v} />
          </aside>
        )}
        <details className="one-tools" open={!unified || tab === 'Merge'}>
          <summary hidden={!unified}>Balance details</summary>
          <div className={unified ? 'account-options' : 'pv-stack'}>
            <section className="pv-card pv-stack pv-balance">
              <div className="pv-row">
                <h2>Private balance</h2>
                <button
                  className="icon"
                  aria-label="Refresh private balance"
                  disabled={!!busy}
                  onClick={() =>
                    run('Refreshing', async () => {
                      await refresh()
                    })
                  }
                >
                  <RefreshCw size={17} />
                </button>
              </div>
              {release.vaults.length > 1 && (
                <select
                  disabled={pinned || !!busy || !!pending}
                  aria-label="Vault asset"
                  value={v.deploy}
                  onChange={(e) => select(release.vaults.find((vault) => vault.deploy === e.target.value)!)}
                >
                  {release.vaults.map((vault) => (
                    <option key={vault.deploy} value={vault.deploy}>
                      {vault.asset.symbol} · {short(vault.address)}
                    </option>
                  ))}
                </select>
              )}
              <strong className="pv-total">
                {snapshot ? pretty(v, snapshot.total) : '—'} <span>{symbol}</span>
              </strong>
              {snapshot ? (
                <small>
                  {snapshot.unspent.length} available {snapshot.unspent.length === 1 ? 'note' : 'notes'} ·
                  Block {String(snapshot.block)}
                  <br />
                  Recent payments can change until BNB Smart Chain finalizes the block.
                </small>
              ) : (
                <p>Waiting for a verified vault scan.</p>
              )}
              <div className="pv-rule" />
              {snapshot && (
                <div className="pv-row">
                  <span>Available in one payment</span>
                  <b>{fmt(spendable(snapshot))}</b>
                </div>
              )}
              {snapshot && snapshot.unspent.length > 1 && !pinned && (
                <button className="weak" disabled={!!busy || !!pending} onClick={() => change('Merge')}>
                  <Combine size={15} />
                  Combine notes
                </button>
              )}
              <details className="pv-details">
                <summary>Vault and recovery</summary>
                <div className="pv-stack">
                  <p>
                    One payment can spend up to two notes. Combine notes to make a larger payment. A fresh
                    scan reads the shared tree from the beginning.
                  </p>
                  <code>{v.address}</code>
                  {v.asset.address && (
                    <div>
                      Token contract<code>{v.asset.address}</code>
                    </div>
                  )}
                  <button
                    className="weak"
                    disabled={!!busy}
                    onClick={() =>
                      run('Scanning', async () => {
                        await refresh(true)
                      })
                    }
                  >
                    Rescan all notes
                  </button>
                  {snapshot && snapshot.notes.length > 0 && (
                    <div className="pv-notes">
                      {snapshot.notes
                        .slice()
                        .reverse()
                        .map((o) => (
                          <div key={o.index} className="pv-row">
                            <span>
                              #{o.index} · {o.spent ? 'Spent' : 'Available'}
                            </span>
                            <b>{fmt(BigInt(o.note.amount))}</b>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </details>
              {payer && (
                <div className="pv-row">
                  <span>Public wallet · {short(payer.address)}</span>
                  <button
                    className="link"
                    disabled={!!busy}
                    onClick={() => {
                      attach(undefined)
                      optIn(false)
                    }}
                  >
                    Disconnect
                  </button>
                </div>
              )}
            </section>
            <p className="pv-foot">
              Private notes are encrypted. Deposits, public payouts, gas payers and timing are visible. This
              wallet locks after {unified?.minutes ?? 10} minutes of inactivity.
            </p>
          </div>
        </details>
        <section className="pv-card pv-stack">
          {firstDeposit ? (
            <>
              <h1>
                {notice.startsWith('Shield confirmed')
                  ? 'BNB shielded'
                  : review
                    ? 'Review deposit'
                    : 'Shield BNB'}
              </h1>
            </>
          ) : unified && !pinned && tab === 'Fund perps' ? (
            <a className="link" href="/fund-perps">
              Use a public wallet instead
            </a>
          ) : unified && !pinned && tab !== 'Merge' ? (
            <>
              <div className="one-row">
                <h1>
                  {tab === 'Shield'
                    ? 'Shield ' + symbol
                    : tab === 'Withdraw'
                      ? 'Unshield ' + symbol
                      : 'Payments'}
                </h1>
                <a href="/app" aria-label="Close" className="one-close">
                  <X size={20} />
                </a>
              </div>
              <div className="account-tabs">
                {(tab === 'Send' || tab === 'Receive'
                  ? [
                      ['/send', 'Send'],
                      ['/receive', 'Receive'],
                    ]
                  : [
                      ['/shield', 'Shield'],
                      ['/withdraw', 'Unshield'],
                    ]
                ).map(([href, label]) => (
                  <a key={href} href={href} aria-current={location.pathname === href ? 'page' : undefined}>
                    {label === 'Send' ? (
                      <ArrowUpRight />
                    ) : label === 'Receive' ? (
                      <ArrowDownLeft />
                    ) : label === 'Shield' ? (
                      <Shield />
                    ) : (
                      <ShieldOff />
                    )}
                    {label}
                  </a>
                ))}
              </div>
            </>
          ) : pinned ? (
            <div className="pv-row">
              <h2>{fund ? 'Fund perps' : 'Payment request'}</h2>
              <a className="link" href={unified ? '/app' : '/private'}>
                Close request
              </a>
            </div>
          ) : (
            <div className="pv-tabs">
              {tabs.map(([name, Icon]) => (
                <button key={name} disabled={!!busy} aria-pressed={tab === name} onClick={() => change(name)}>
                  <Icon size={15} />
                  {unified && name === 'Withdraw' ? 'Unshield' : name}
                </button>
              ))}
              {unified ? (
                <a className="link" href="/fund-perps">
                  Fund perps ↗
                </a>
              ) : (
                canFund && (
                  <button
                    disabled={!!busy || !!pending}
                    aria-pressed={tab === 'Fund perps'}
                    onClick={() => change('Fund perps')}
                  >
                    <ChartCandlestick size={15} />
                    Fund perps
                  </button>
                )
              )}
            </div>
          )}
          {busy && (
            <p role="status" className="pv-notice">
              {busy}… {!unified && progress}
            </p>
          )}
          {notice && (
            <p role="status" className="pv-success">
              {notice}
              {unified && notice.includes(' confirmed') && (
                <>
                  {' '}
                  <a className="btn primary" href={afterShield ?? '/app'}>
                    {afterShield ? 'Continue to funding' : 'Go to dashboard'}
                  </a>
                </>
              )}
            </p>
          )}
          {!review && shownError}
          {!saved && (
            <p role="alert">
              Encrypted history could not be saved. Copy any receipt and transaction hash before leaving.
            </p>
          )}
          {copy && (
            <>
              <p>
                Sharing this receipt discloses the recipient and amount. A public gas payer may be
                identifiable.
              </p>
              <Share value={copy} label="receipt" />
            </>
          )}
          {pending && (
            <div className="pv-stack pv-pending">
              <h3>
                {pending.kind} · {fmt(BigInt(pending.amount))}
              </h3>
              <p>This transaction is unconfirmed. Check it before submitting another payment.</p>
              {pending.hash ? (
                <code>{pending.hash}</code>
              ) : (
                <label className="pv-field">
                  Original transaction hash
                  <input placeholder="0x…" value={manual} onChange={(e) => inputHash(e.target.value)} />
                </label>
              )}
              {!pending.hash && pending.relayed && (
                <button
                  className="weak"
                  disabled={!!busy}
                  onClick={() =>
                    run('Looking up the original relay request', async () => {
                      const hash = await relayTransaction(v, pending.data)
                      await settle({ ...pending, hash }, false)
                    })
                  }
                >
                  Find relay transaction
                </button>
              )}
              {!pending.hash && pending.fromBlock && (
                <button
                  className="weak"
                  disabled={!!busy}
                  onClick={() =>
                    run('Looking for the original transaction', async () => {
                      const hash = await findTransaction(
                        v,
                        pending.data,
                        BigInt(pending.fromBlock!),
                        abort.current.signal,
                      )
                      await settle({ ...pending, hash }, false)
                    })
                  }
                >
                  Search vault events
                </button>
              )}
              <button
                className="weak"
                disabled={!!busy || (!pending.hash && !validHash(manual))}
                onClick={() =>
                  run('Checking payment', () =>
                    settle(
                      { ...pending, hash: pending.hash ?? (validHash(manual) ? manual : undefined) },
                      false,
                    ),
                  )
                }
              >
                Check transaction
              </button>
              <button
                className="link"
                disabled={!!busy}
                onClick={() => {
                  if (
                    !window.confirm(
                      'Only clear this warning after checking the wallet, vault and explorer. The original transaction can still confirm. Clearing will discard its local receipt details.',
                    )
                  )
                    return
                  remember(journal.current.filter((e) => e !== pending))
                  if (fund) location.assign('/funding')
                }}
              >
                I checked the original transaction and it failed
              </button>
            </div>
          )}
          {afterShield || (firstDeposit && notice.startsWith('Shield confirmed')) ? null : completed ? (
            <>
              <p>There is a matching payment in this browser’s history. Check it before paying again.</p>
              {fund && unified?.continueDeposit ? (
                <button className="primary" onClick={() => unified.continueDeposit?.(fund.id)}>
                  Continue to Funding
                </button>
              ) : (
                <a className="btn weak" href={fund ? fundingUrl : unified ? '/activity' : '/private'}>
                  {fund ? 'Continue to Funding' : 'Open wallet'}
                </a>
              )}
            </>
          ) : tab === 'Receive' ? (
            snapshot && (
              <Receive
                compact={!!unified}
                v={v}
                recipient={keys.recipient}
                directory={release.directory}
                payer={payer}
                connect={connectPayer}
                run={run}
                busy={!!busy}
              />
            )
          ) : tab === 'Fund perps' ? (
            canFund ? (
              snapshot && (
                <FundPerps vault={v} history={history} available={spendable(snapshot)} onReady={onReady} />
              )
            ) : (
              <p>Private funding requires a BNB vault and an active relay.</p>
            )
          ) : (
            !pending && (
              <>
                {!unified && tab === 'Shield' && (
                  <p>
                    Deposit {symbol} from your public BNB Smart Chain wallet into a note only your private
                    wallet can spend.
                  </p>
                )}
                {tab === 'Merge' && (
                  <>
                    <h2>Combine notes</h2>
                    <p>
                      Replace your two smallest available notes with one encrypted note. The transaction still
                      uses gas.
                    </p>
                  </>
                )}
                {tab === 'Send' && (
                  <>
                    <label className="pv-field">
                      Payment link or private address
                      <textarea
                        rows={unified ? 1 : 3}
                        value={target}
                        readOnly={!!request}
                        disabled={!!busy}
                        spellCheck={false}
                        placeholder={
                          release.directory
                            ? 'blindside address, link or listed wallet'
                            : 'Paste a Payment link or private address'
                        }
                        onChange={(e) => {
                          const next = e.target.value.trim()
                          setTarget(next)
                          if (next.startsWith(location.origin + '/private#pay=')) {
                            try {
                              const a = readPayment(v, next).amount
                              if (a) setAmount(a)
                            } catch {
                              /* Reviewed on submit. */
                            }
                          }
                        }}
                      />
                    </label>
                    {directory && (
                      <p>
                        Reviewing sends this public address to the directory to look up a signed recipient.
                      </p>
                    )}
                  </>
                )}
                {tab === 'Withdraw' && (
                  <>
                    {fund && (
                      <p>
                        {fund.label} · This payout goes to your separate BNB Smart Chain wallet. You sign a
                        separate Aster deposit in Funding. Timing and amounts can link this payout to trading
                        activity.
                      </p>
                    )}
                    <label className="pv-field">
                      Public recipient
                      <input
                        placeholder="0x…"
                        spellCheck={false}
                        value={target}
                        readOnly={!!fund}
                        disabled={!!busy}
                        onChange={(e) => setTarget(e.target.value.trim())}
                      />
                    </label>
                    {unified && (
                      <button
                        className="link"
                        type="button"
                        disabled={!!busy}
                        onClick={() =>
                          void run('Checking public wallet', async () => {
                            const dest = await connect()
                            setTarget(dest.address)
                          })
                        }
                      >
                        Use my public wallet
                      </button>
                    )}
                    {!unified && <p>Anyone can see the payout address and amount on BNB Smart Chain.</p>}
                  </>
                )}
                {tab === 'Merge' ? (
                  snapshot &&
                  snapshot.unspent.length >= 2 && (
                    <strong className="pv-total">{fmt(mergeValue(snapshot))}</strong>
                  )
                ) : (
                  <label className="pv-field">
                    <span className="pv-row">
                      {unified ? (tab === 'Shield' ? 'Public balance' : 'Shielded balance') : 'Amount'}
                      <span>
                        {unified
                          ? tab === 'Shield'
                            ? publicBnb !== undefined
                              ? fmt(publicBnb)
                              : symbol
                            : snapshot
                              ? fmt(snapshot.total)
                              : symbol
                          : symbol}
                      </span>
                    </span>
                    <div className={unified ? 'one-input' : ''}>
                      <input
                        aria-label="Amount"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={amount}
                        readOnly={!!fund || !!requested}
                        disabled={!!busy}
                        onChange={(e) => setAmount(e.target.value)}
                      />
                      {unified && (
                        <>
                          {symbol}
                          {tab === 'Shield' && publicBnb !== undefined && (
                            <button
                              type="button"
                              className="link"
                              disabled={!!busy}
                              title="Leave a network gas reserve"
                              onClick={() =>
                                void run('Checking network gas', async () => {
                                  // Use the same conservative shield reserve as the return flow.
                                  const reserve = (await reader.getGasPrice()) * 1_500_000n
                                  if (reserve <= 0n || publicBnb <= reserve)
                                    throw Error('Leave enough BNB for network gas.')
                                  setAmount(pretty(v, publicBnb - reserve))
                                })
                              }
                            >
                              Max
                            </button>
                          )}
                          {!requested && tab !== 'Shield' && snapshot && (
                            <button
                              className="link"
                              type="button"
                              disabled={!!busy}
                              onClick={() => setAmount(pretty(v, spendable(snapshot)))}
                            >
                              Max
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </label>
                )}
                {unified && tab !== 'Merge' && (
                  <div className="amount-preview one-stack">
                    <div>
                      <span className="one-note">
                        <ArrowDown size={18} />
                        {tab === 'Send'
                          ? 'Recipient gets'
                          : tab === 'Shield'
                            ? 'Added to shielded balance'
                            : 'Public payout'}
                      </span>
                      <strong>{inputValue ? fmt(exit?.net ?? inputValue) : '—'}</strong>
                    </div>
                    <div className="one-row">
                      {tab === 'Withdraw'
                        ? 'Vault exit fee'
                        : tab === 'Send'
                          ? 'Payment fee'
                          : 'blindside fee'}
                      <b>{tab === 'Withdraw' ? (exit ? fmt(exit.fee) : '—') : 'Free'}</b>
                    </div>
                    {tab !== 'Send' && (
                      <div className="one-row">
                        Network <b>BNB Smart Chain</b>
                      </div>
                    )}
                    <p>
                      {tab === 'Shield'
                        ? 'The deposit is public. Your shielded balance stays private. Leave enough BNB for network gas.'
                        : tab === 'Send'
                          ? 'You can share a receipt showing the recipient and amount.'
                          : 'The amount and your receiving address will be public on BNB Smart Chain.'}
                    </p>
                  </div>
                )}
                {!unified && exit && (
                  <>
                    <Row name="Exit fee">{fmt(exit.fee)}</Row>
                    <Row name="Recipient gets">{fmt(exit.net)}</Row>
                  </>
                )}
                {tab !== 'Shield' && (
                  <details open={direct || !relayEnabled}>
                    <summary>Gas and privacy</summary>
                    {!fund && (
                      <label className="pv-check">
                        <input
                          type="checkbox"
                          checked={direct}
                          disabled={!!busy}
                          onChange={(e) => optIn(e.target.checked)}
                        />
                        Pay gas with a public wallet and reveal its address on-chain.
                      </label>
                    )}
                    <p>
                      {direct
                        ? 'The public payer can be linked to this action.'
                        : sponsored
                          ? 'The relay pays gas and can see your network address. No wallet signature is needed.'
                          : fund
                            ? 'The relay is unavailable. Return to Funding when it is available.'
                            : 'The relay is unavailable. Wait for it or explicitly choose a public gas payer.'}
                    </p>
                  </details>
                )}
                {!sponsored && (tab === 'Shield' || direct) && !payer ? (
                  <button className="primary" disabled={!!busy} onClick={connectPayer}>
                    Connect BNB Smart Chain wallet
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={!readyToReview}
                    onClick={() => run('Reviewing', buildReview)}
                  >
                    Review {callLabel}
                  </button>
                )}
              </>
            )
          )}
          {firstDeposit && !notice.startsWith('Shield confirmed') && !busy && (
            <a href="/app" className="btn weak">
              Skip to dashboard
            </a>
          )}
        </section>
      </div>
      {history.length > 0 && !unified && (
        <section className="pv-card pv-stack pv-history">
          <h2>Wallet activity</h2>
          <p>
            Recent actions and outgoing receipts are encrypted on this browser. Restoring a backup recovers
            your notes. Keep separate copies of receipts you need.
          </p>
          {history.map((entry) => (
            <div key={entry.data} className="pv-record">
              <div>
                <b>
                  {entry.kind} · {fmt(BigInt(entry.amount))}
                </b>
                <small>
                  {new Date(entry.time).toLocaleString()} · {entry.confirmed ? 'Confirmed' : 'Unconfirmed'}
                </small>
              </div>
              {entry.hash && (
                <div>
                  <code>{short(entry.hash)}</code>
                  <CopyButton label="Copy hash" className="link" text={entry.hash} />
                </div>
              )}
              {receiptUrl(v, entry) && (
                <CopyButton label="Copy receipt link" className="link" text={receiptUrl(v, entry)} />
              )}
              {entry.fundingId && entry.hash && entry.confirmed && (
                <button
                  type="button"
                  className="link"
                  disabled={!!busy}
                  onClick={() =>
                    run('Checking funding payout', async () => {
                      try {
                        await recordFunding(entry.fundingId!, entry.hash!)
                        location.assign('/funding#transfer=' + entry.fundingId)
                      } catch {
                        throw Error(
                          'The payout was confirmed. Check your receiving wallet and return to Funding. Do not withdraw again.',
                        )
                      }
                    })
                  }
                >
                  Open funding
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      {review && (
        <Modal title={'Review ' + callLabel} onClose={clearReview} busy={!!busy}>
          <div className="pv-stack pv-review">
            <div className="summary">
              {!unified && <Row name="Asset">{symbol}</Row>}
              <Row name="Amount">{fmt(review.amount)}</Row>
              {review.kind === 'Withdraw' && (
                <>
                  <Row name={`Fee (${v.exitBps / 100}%)`}>{fmt(exitValue(v, review.amount).fee)}</Row>
                  <Row name="Public payout">{fmt(exitValue(v, review.amount).net)}</Row>
                </>
              )}
              {!unified && !!review.count && <Row name="Notes spent">{review.count}</Row>}
              {!unified && !!review.left && <Row name="Private change">{fmt(review.left)}</Row>}
            </div>
            {review.lookup && (
              <div className="pv-field">
                Listed wallet<code>{review.lookup}</code>
              </div>
            )}
            {review.kind === 'Send' && (
              <div className="pv-field">
                Private recipient<code>{privateAddress(v, review.target)}</code>
              </div>
            )}
            {review.kind === 'Withdraw' && (
              <div className="pv-field">
                Public recipient<code>{review.target}</code>
              </div>
            )}
            {review.approval !== undefined ? (
              <>
                <p>
                  {review.approval === 0n
                    ? 'Reset the old allowance to zero before approving this deposit.'
                    : 'Approve exactly ' +
                      fmt(review.approval) +
                      ' for this vault. The deposit requires a separate confirmation.'}
                </p>
                <code>{v.address}</code>
              </>
            ) : null}
            {unified && !review.payer ? (
              <details className="pv-details">
                <summary>Payment details</summary>
                {!!review.count && <Row name="Notes spent">{review.count}</Row>}
                {!!review.left && <Row name="Private change">{fmt(review.left)}</Row>}
                <div className="pv-field">
                  Relay address<code>{review.submitter}</code>
                </div>
              </details>
            ) : (
              <div className="pv-field">
                {review.payer ? 'Public gas payer' : 'Relay address'}
                <code>{review.submitter}</code>
              </div>
            )}
            <p>
              {review.payer
                ? 'Your wallet address will be visible. Check the gas fee before signing.'
                : unified
                  ? 'Confirming submits the payment immediately.'
                  : 'The relay can submit this proof immediately. You will not see another wallet prompt.'}
            </p>
            <label className="pv-check">
              <input
                type="checkbox"
                disabled={!!busy}
                checked={checked}
                onChange={(e) => confirm(e.target.checked)}
              />
              {unified
                ? 'I checked the details and approve this transaction.'
                : 'I checked the details and authorize this transaction with real assets.'}
            </label>
            {shownError}
            <button
              className="primary"
              disabled={!checked || !!busy}
              onClick={() => run('Preparing transaction', send)}
            >
              {busy
                ? busy + '…'
                : review.approval === undefined
                  ? 'Confirm ' + callLabel
                  : review.approval === 0n
                    ? 'Reset allowance'
                    : 'Approve exact amount'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
