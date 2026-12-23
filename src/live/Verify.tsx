import { bscMainnet } from '../bsc.ts'
import { useState } from 'react'
import { ArrowLeft, CheckCircle2, Clock3, LoaderCircle, XCircle } from 'lucide-react'
import {
  createPublicClient,
  getAddress,
  http,
  isAddress,
  TransactionReceiptNotFoundError,
  zeroAddress,
  zeroHash,
  type Hash,
} from 'viem'
import { bnbText } from './balance-read'
import './verify.css'

const chain = createPublicClient({
  cacheTime: 0,
  ccipRead: false,
  transport: http(bscMainnet.rpc, {
    retryCount: 0,
    timeout: 9500,
    fetchOptions: {
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    },
  }),
})
const valid = (s: unknown): s is Hash =>
  typeof s === 'string' && /^0x[0-9a-f]{64}$/i.test(s) && s !== zeroHash
type Result =
  | { stage: 'pending' }
  | { stage: 'reverted' | 'included' | 'finalized'; recipient: string; amount: string; block: string }
class ReceiptIssue extends Error {}
const mismatch = () =>
  new ReceiptIssue('Transaction and block records disagree. Check the hash and try again.')
export async function checkPayment(value: string): Promise<Result> {
  const hash = value.trim().toLowerCase()
  if (!valid(hash))
    throw new ReceiptIssue('Enter a full transaction hash beginning with 0x and followed by 64 hex digits.')
  if ((await chain.getChainId()) !== bscMainnet.id)
    throw new ReceiptIssue('The network could not be verified as BNB Smart Chain.')
  const receipt = await chain.getTransactionReceipt({ hash }).catch((e) => {
    if (e instanceof TransactionReceiptNotFoundError) return undefined
    throw e
  })
  if (!receipt) return { stage: 'pending' }
  if (
    receipt.transactionHash?.toLowerCase() !== hash ||
    !valid(receipt.blockHash) ||
    typeof receipt.blockNumber !== 'bigint'
  )
    throw mismatch()
  const [tx, block] = await Promise.all([
    chain.getTransaction({ hash }),
    chain.getBlock({ blockNumber: receipt.blockNumber }),
  ])
  if (
    tx.hash?.toLowerCase() !== hash ||
    tx.chainId !== bscMainnet.id ||
    block.number !== receipt.blockNumber ||
    tx.blockNumber !== block.number ||
    tx.blockHash !== receipt.blockHash ||
    block.hash !== receipt.blockHash ||
    !block.transactions.some((h) => h.toLowerCase() === hash)
  )
    throw mismatch()
  if (
    !tx.to ||
    !isAddress(tx.to) ||
    tx.to === zeroAddress ||
    tx.input !== '0x' ||
    typeof tx.value !== 'bigint' ||
    tx.value <= 0n
  )
    throw new ReceiptIssue(
      'Only direct native BNB payments with a positive amount and empty transaction data can be checked here.',
    )
  if (
    !receipt.to ||
    getAddress(receipt.to) !== getAddress(tx.to) ||
    getAddress(receipt.from) !== getAddress(tx.from)
  )
    throw mismatch()
  const data = {
    recipient: getAddress(tx.to),
    amount: bnbText(tx.value),
    block: block.number.toLocaleString('en-US'),
  }
  if (receipt.status === 'reverted') return { stage: 'reverted', ...data }
  if (receipt.status !== 'success') throw mismatch()
  const final = await chain.getBlock({ blockTag: 'finalized' }).catch(() => undefined)
  if (final?.number === block.number && final.hash !== block.hash) throw mismatch()
  const finalized = final && valid(final.hash) && final.number >= block.number
  return { stage: finalized ? 'finalized' : 'included', ...data }
}
const copy = {
  pending: [
    'Receipt pending',
    'BNB Smart Chain hasn’t returned a receipt. The transaction may be pending, dropped or unknown.',
  ],
  included: ['Included in a block', 'The transaction succeeded on BNB Smart Chain and is awaiting finality.'],
  finalized: ['Payment finalized', 'BNB Smart Chain finalized this native BNB transfer.'],
  reverted: ['Payment reverted', 'The transaction failed. No BNB was transferred to this recipient.'],
}
export default function Verify() {
  const [hash, setHash] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result>()
  async function check() {
    if (pending) return
    setPending(true)
    setError('')
    setResult(undefined)
    try {
      setResult(await checkPayment(hash))
    } catch (e) {
      setError(
        e instanceof ReceiptIssue
          ? e.message
          : 'Unable to verify this payment with BNB Smart Chain. Try again shortly.',
      )
    } finally {
      setPending(false)
    }
  }
  return (
    <main className="container">
      <section className="panel live-verify">
        <a href="/activity" className="link">
          <ArrowLeft size={15} />
          Funding activity
        </a>
        <h1>Verify a payment</h1>
        <p>
          Enter a transaction hash to check a direct BNB payment. blindside sends the hash to BNB Smart
          Chain’s public RPC.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void check()
          }}
        >
          <label className="field-label" htmlFor="payment-hash">
            BNB Smart Chain transaction hash
          </label>
          <input
            id="payment-hash"
            autoComplete="off"
            spellCheck={false}
            placeholder="0x…"
            value={hash}
            disabled={pending}
            onChange={(e) => {
              setHash(e.target.value)
              setResult(undefined)
              setError('')
            }}
          />
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="primary full" disabled={pending || !hash.trim()}>
            {pending ? (
              <>
                <LoaderCircle className="spin" size={16} />
                Checking BNB Smart Chain…
              </>
            ) : result ? (
              'Check again'
            ) : (
              'Verify payment'
            )}
          </button>
        </form>
        {result && (
          <div className="live-verify-result" role="status">
            <h2>
              {result.stage === 'finalized' ? (
                <CheckCircle2 size={20} className="pos" />
              ) : result.stage === 'reverted' ? (
                <XCircle className="neg" size={20} />
              ) : (
                <Clock3 size={20} />
              )}
              {copy[result.stage][0]}
            </h2>
            <p>{copy[result.stage][1]}</p>
            {result.stage !== 'pending' && (
              <dl>
                <dt>{result.stage === 'reverted' ? 'Attempted amount' : 'Amount'}</dt>
                <dd>{result.amount} BNB</dd>
                <dt>Recipient</dt>
                <dd>{result.recipient}</dd>
                <dt>Block</dt>
                <dd>{result.block}</dd>
              </dl>
            )}
          </div>
        )}
        <p className="live-verify-note">
          This verifies a direct BNB transfer only. Check your perps balance for deposit credit.
        </p>
      </section>
    </main>
  )
}
