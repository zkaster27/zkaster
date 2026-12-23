import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAbiItem,
  getAddress,
  isAddress,
  numberToHex,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type Hash,
} from 'viem'
import { vaultAbi } from './abi'
import { network, reader, checkRate, verifyVault, type VaultInfo } from './release'
import { noteDomain, parseRecipient, sealNote, type AccountKeys } from './keys'
import { disclosure, paymentNote, validHash, type Receipt, type Disclosure } from './links'
import { createVaultNote, noteCommitment, noteNullifier, vaultContext, type VaultRequest } from './model'
import { plan, type Operation } from './planning'
import type { Snapshot } from './scan'
import type { Entry } from './journal'
import { prove } from './proof'
import { requireAccount, relay, type Payer } from './service'

export function exitValue(v: VaultInfo, gross: bigint) {
  if (
    gross <= 0n ||
    gross >= 1n << 128n ||
    !Number.isInteger(v.exitBps) ||
    v.exitBps < 0 ||
    v.exitBps >= 10000
  )
    throw Error('Invalid exit amount or fee.')
  const fee = (gross * BigInt(v.exitBps)) / 10000n
  return { fee, net: gross - fee }
}
export function grossFor(v: VaultInfo, net: bigint) {
  if (v.asset.address || net <= 0n || v.exitBps >= 10000)
    throw Error('This funding request requires a native BNB vault.')
  // net = ceil(gross * (10,000 - bps) / 10,000). Pick the smallest matching gross.
  const amount = ((net - 1n) * 10000n) / BigInt(10000 - v.exitBps) + 1n
  if (exitValue(v, amount).net !== net) throw Error('The funding amount cannot be matched exactly.')
  return amount
}

export type Ready = { data: Hex; value: bigint; submitter: Address; disclosure?: Disclosure }
export async function buildPayment(
  v: VaultInfo,
  s: Snapshot,
  k: AccountKeys,
  kind: Operation,
  n: bigint,
  target: string,
  submitter: Address,
  signal?: AbortSignal,
): Promise<Ready> {
  const { input, input2, left } = plan(s, kind, n, target)
  const to = kind === 'Send' ? target : k.recipient
  const details = kind === 'Send' ? disclosure(to, n) : undefined
  const owner = parseRecipient(k.recipient).owner
  const recipient = details
    ? paymentNote(v, details)
    : kind === 'Withdraw'
      ? undefined
      : createVaultNote(n, owner)
  const change = left ? createVaultNote(left, owner) : undefined
  const domain = noteDomain(v)
  const recipientData = recipient
    ? sealNote(recipient, to, domain)
    : kind === 'Withdraw' && v.feeCollector
      ? numberToHex(v.exitBps, { size: 2 })
      : '0x'
  const changeData = change ? sealNote(change, k.recipient, domain) : '0x'
  const request: VaultRequest = {
    chainId: v.chainId,
    vault: v.address,
    submitter,
    leaves: s.leaves,
    ...(input ? { index: input.index, input: input.note, secret: k.secret } : {}),
    ...(input2 ? { index2: input2.index, input2: input2.note } : {}),
    ...(kind === 'Withdraw' ? { publicRecipient: getAddress(target) } : {}),
    recipient,
    change,
    recipientData,
    changeData,
  }
  const expected = [
    input ? s.root : 0n,
    input ? noteNullifier(input.note, k.secret) : 0n,
    change ? noteCommitment(change) : 0n,
    recipient ? noteCommitment(recipient) : 0n,
    kind === 'Withdraw' ? n : 0n,
    kind === 'Withdraw' ? BigInt(target) : 0n,
    vaultContext(request),
    kind === 'Shield' ? n : 0n,
    input2 ? noteNullifier(input2.note, k.secret) : 0n,
  ]
  const { a, b, c, signals } = await prove(request, signal)
  if (signals.length !== expected.length || !expected.every((value, i) => signals[i] === value))
    throw Error('The proof does not match the reviewed transaction.')
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: 'transact',
    args: [a, b, c, signals, changeData, recipientData],
  })
  return { data, value: v.asset.address ? 0n : signals[7], submitter, disclosure: details }
}

function decode(data: Hex) {
  const call = decodeFunctionData({ abi: vaultAbi, data })
  if (
    call.functionName !== 'transact' ||
    encodeFunctionData({ abi: vaultAbi, functionName: call.functionName, args: call.args }) !==
      data.toLowerCase()
  )
    throw Error('Invalid vault call.')
  return call.args
}

// Match the locally encrypted deposit history without storing sender addresses
// or asking a public RPC which wallet made a deposit.
export function shieldedFrom(v: VaultInfo, data: Hex, submitter: Address) {
  const [, , , signals, changeData, recipientData] = decode(data)
  return (
    signals[7] > 0n &&
    signals[6] ===
      vaultContext({ chainId: v.chainId, vault: v.address, submitter, changeData, recipientData })
  )
}

export function isPerpsUnshield(entry: Entry, tradingWallet: Address) {
  if (entry.kind !== 'Withdraw') return false
  if (entry.forPerps !== undefined) return entry.forPerps
  if (entry.fundingId) return true
  // Older automatic funding entries only recorded the relay and the vault call.
  if (!entry.relayed) return false
  try {
    const [, , , signals] = decode(entry.data)
    return signals[4] > 0n && signals[4] === BigInt(entry.amount) && signals[5] === BigInt(tradingWallet)
  } catch {
    return false
  }
}

export async function tokenAllowance(v: VaultInfo, payer: Payer, amount: bigint) {
  if (!v.asset.address) return
  const call = { address: v.asset.address, abi: erc20Abi } as const
  const [balance, allowance] = await Promise.all([
    reader.readContract({ ...call, functionName: 'balanceOf', args: [payer.address] }),
    reader.readContract({ ...call, functionName: 'allowance', args: [payer.address, v.address] }),
  ])
  if (balance < amount) throw Error('This wallet does not have enough ' + v.asset.symbol + '.')
  if (allowance < amount) return allowance === 0n ? amount : 0n
}

export async function vaultGas(account: Address, to: Address, value: bigint, data: Hex) {
  const [estimate, price] = await Promise.all([
    reader.estimateGas({ account, to, value, data }),
    reader.getGasPrice(),
  ]).catch(() => {
    throw Error('BNB Smart Chain could not simulate this transaction. Check the wallet and refresh the vault.')
  })
  if (estimate <= 0n || price <= 0n) throw Error('Gas estimate unavailable.')
  const gas = (estimate * 125n + 99n) / 100n
  return { gas, cost: gas * price }
}

async function fee(payer: Payer, to: Address, value: bigint, data: Hex) {
  const [{ gas, cost }, balance] = await Promise.all([
    vaultGas(payer.address, to, value, data),
    reader.getBalance({ address: payer.address }),
  ])
  if (payer.maxGasCost !== undefined && cost > payer.maxGasCost)
    throw Error('Gas increased. Review the new shielding amount before confirming.')
  if (balance < value + cost) throw Error('Keep enough BNB in the connected wallet for the amount and gas.')
  return gas
}
async function walletSend(payer: Payer, to: Address, value: bigint, data: Hex, gas: bigint) {
  const hash = await payer.provider.request({
    method: 'eth_sendTransaction',
    params: [
      {
        chainId: numberToHex(network.id),
        from: payer.address,
        to,
        value: numberToHex(value),
        gas: numberToHex(gas),
        data,
      },
    ],
  })
  if (!validHash(hash)) throw Error('The wallet did not return a transaction hash.')
  return hash
}
export async function approve(
  v: VaultInfo,
  payer: Payer,
  amount: bigint,
  approval: bigint,
  signal?: AbortSignal,
) {
  const token = v.asset.address
  if (!token || amount <= 0n || (approval !== 0n && approval !== amount)) throw Error('Invalid approval.')
  await verifyVault(v)
  if ((await tokenAllowance(v, payer, amount)) !== approval)
    throw Error('The allowance changed. Review the deposit again.')
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [v.address, approval] })
  const gas = await fee(payer, token, 0n, data)
  await requireAccount(payer)
  signal?.throwIfAborted()
  const hash = await walletSend(payer, token, 0n, data, gas)
  const receipt = await reader.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 90000 })
  if (receipt.status !== 'success' || receipt.transactionHash !== hash)
    throw Error('The wallet approval was not confirmed.')
  const allowed = await reader.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [payer.address, v.address],
  })
  if (allowed !== approval) throw Error('Check the current token allowance in your wallet.')
}

export async function broadcast(
  v: VaultInfo,
  ready: Ready,
  payer: Payer | undefined,
  relayAddress: Address | undefined,
  beforeSubmit: () => Promise<void>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const { submitter, value, data } = ready
  const [, , , fields, changeData, recipientData] = decode(data)
  const expected = payer?.address ?? relayAddress
  if (
    !expected ||
    !isAddress(expected) ||
    expected === zeroAddress ||
    getAddress(expected) !== getAddress(submitter) ||
    value !== (v.asset.address ? 0n : fields[7]) ||
    (!payer && fields[7] !== 0n) ||
    vaultContext({ chainId: v.chainId, vault: v.address, submitter, changeData, recipientData }) !== fields[6]
  )
    throw Error('The proof is bound to a different account or vault.')
  await verifyVault(v)
  if (fields[4] && v.feeCollector) {
    if (recipientData !== numberToHex(v.exitBps, { size: 2 })) throw Error('Review the withdrawal fee again.')
    await checkRate(v)
  }
  if (payer && fields[7] && (await tokenAllowance(v, payer, fields[7])) !== undefined)
    throw Error('The allowance changed. Review the deposit again.')
  const gas = payer ? await fee(payer, v.address, value, data) : 0n
  if (payer) await requireAccount(payer)
  signal?.throwIfAborted()
  await beforeSubmit()
  if (payer) await requireAccount(payer)
  signal?.throwIfAborted()
  return payer ? walletSend(payer, v.address, value, data, gas) : relay(v, data)
}

// A dropped acknowledgement must never cause a second submission. Look for
// the action in public vault events, without querying an individual note.
// The complete transaction is checked again before confirming the payment.
export async function findTransaction(
  v: VaultInfo,
  data: Hex,
  start: bigint,
  signal?: AbortSignal,
): Promise<Hash> {
  const [, , , s] = decode(data)
  const [, tip] = await Promise.all([verifyVault(v), reader.getBlock({ blockTag: 'latest' })])
  if (start < v.deployedBlock || start > tip.number) throw Error('Check the original transaction hash.')
  for (let fromBlock = start; fromBlock <= tip.number; fromBlock += 1000n) {
    signal?.throwIfAborted()
    const toBlock = fromBlock + 999n < tip.number ? fromBlock + 999n : tip.number
    const params = { address: v.address, fromBlock, toBlock, strict: true } as const
    const match = s[1]
      ? (
          await reader.getLogs({ ...params, event: getAbiItem({ abi: vaultAbi, name: 'NullifierSpent' }) })
        ).find((log) => log.args.nullifier === s[1])
      : (await reader.getLogs({ ...params, event: getAbiItem({ abi: vaultAbi, name: 'NoteAdded' }) })).find(
          (log) => log.args.commitment === s[3],
        )
    if (match && validHash(match.transactionHash)) {
      await confirmedTransaction(v, match.transactionHash, data)
      return match.transactionHash
    }
  }
  throw Error('No confirmed vault transaction found yet. Wait and check again, or enter the original hash.')
}

export async function confirmedTransaction(v: VaultInfo, hash: Hash, expectedData?: Hex) {
  if (!validHash(hash)) throw Error('Enter a valid transaction hash.')
  const [, tx, receipt, tip] = await Promise.all([
    verifyVault(v),
    reader.getTransaction({ hash }),
    reader.getTransactionReceipt({ hash }),
    reader.getBlock({ blockTag: 'latest' }),
  ])
  const fail = () => Error('This transaction does not match the vault payment.')
  if (
    receipt.status !== 'success' ||
    receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    tx.hash.toLowerCase() !== hash.toLowerCase() ||
    tx.to?.toLowerCase() !== v.address.toLowerCase() ||
    tx.blockHash !== receipt.blockHash ||
    tx.blockNumber !== receipt.blockNumber ||
    receipt.blockNumber < v.deployedBlock ||
    (expectedData && expectedData.toLowerCase() !== tx.input.toLowerCase())
  )
    throw fail()
  if (tip.number <= receipt.blockNumber) throw Error('Waiting for a second block confirmation.')
  const [, , , s, changeData, recipientData] = decode(tx.input)
  if (
    tx.value !== (v.asset.address ? 0n : s[7]) ||
    s[6] !==
      vaultContext({ chainId: v.chainId, vault: v.address, submitter: tx.from, changeData, recipientData })
  )
    throw fail()
  const logs = receipt.logs.filter((o) => o.address.toLowerCase() === v.address.toLowerCase())
  const spent = parseEventLogs({ abi: vaultAbi, logs, eventName: 'NullifierSpent' })
  const outputs = parseEventLogs({ abi: vaultAbi, logs, eventName: 'NoteAdded' })
  const inputs = [s[1], s[8]].filter(Boolean)
  const additions = [
    { commitment: s[2], encryptedNote: changeData },
    { commitment: s[3], encryptedNote: recipientData },
  ].filter((o) => o.commitment)
  if (
    spent.length !== inputs.length ||
    !spent.every(({ args }, i) => args.nullifier === inputs[i]) ||
    outputs.length !== additions.length ||
    !outputs.every(
      ({ args }, i) =>
        args.commitment === additions[i].commitment && args.encryptedNote === additions[i].encryptedNote,
    )
  )
    throw fail()
  if (s[7]) {
    const deposits = parseEventLogs({ abi: vaultAbi, logs, eventName: 'Deposited' })
    if (
      deposits.length !== 1 ||
      deposits[0].args.amount !== s[7] ||
      deposits[0].args.from.toLowerCase() !== tx.from.toLowerCase()
    )
      throw fail()
  }
  let payout: bigint | undefined
  if (s[4]) {
    const withdrawals = parseEventLogs({ abi: vaultAbi, logs, eventName: 'Withdrawn' })
    const paid = parseEventLogs({ abi: vaultAbi, logs, eventName: 'ExitPaid' })
    if (v.feeCollector && !/^0x[0-9a-f]{4}$/i.test(recipientData)) throw fail()
    const { net, fee } = exitValue(v.feeCollector ? { ...v, exitBps: Number(recipientData) } : v, s[4])
    payout = net
    if (
      withdrawals.length !== 1 ||
      BigInt(withdrawals[0].args.to) !== s[5] ||
      withdrawals[0].args.amount !== s[4] ||
      paid.length !== 1 ||
      paid[0].args.net !== net ||
      paid[0].args.fee !== fee ||
      paid[0].args.gross !== s[4]
    )
      throw fail()
  }
  const block = await reader.getBlock({ blockNumber: receipt.blockNumber })
  if (block.hash !== receipt.blockHash) throw Error('Block changed. Check again.')
  return { block: receipt.blockNumber, signals: s, payout }
}

export async function verifyReceipt(v: VaultInfo, d: Receipt) {
  const commitment = noteCommitment(paymentNote(v, d))
  const { block, signals: s } = await confirmedTransaction(v, d.tx)
  if (!s[1] || s[3] !== commitment || s[4] || s[5] || s[7])
    throw Error('This receipt does not match a confirmed private send.')
  const finalized = await reader.getBlock({ blockTag: 'finalized' }).catch(() => undefined)
  return { block, commitment, finalized: !!finalized && finalized.number >= block }
}
