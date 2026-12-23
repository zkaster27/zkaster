import { auditClient } from '../server/bsc-audit.mjs'
import { bscMainnet } from '../src/bsc.ts'
// Read-only fee operations. No key inputs, signing clients or broadcast actions.
// Only audit may use the operator archive endpoint.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  decodeFunctionResult,
  encodeFunctionData,
  keccak256,
  parseAbi,
  parseEventLogs,
  toHex,
  zeroAddress,
} from 'viem'
import { address, check, hash, pins, openRevenueJournal } from '../server/revenue-claims.mjs'
import { auditRevenue } from '../server/revenue-audit.mjs'
import { parseManifest } from '../src/privacy/manifest.ts'
import { attest } from '../src/privacy/attestation.ts'

const abi = parseAbi([
  ...[
    'token',
    'router',
    'keeper',
    'exitCollector',
    'builderSettler',
    'residualRecipient',
    'factory',
    'hook',
  ].map((n) => 'function ' + n + '() view returns (address)'),
  ...[
    'pendingFees',
    'reserve',
    'builderBudget',
    'exitBudget',
    'residualDue',
    'totalBurned',
    'totalSupply',
  ].map((n) => 'function ' + n + '() view returns (uint256)'),
  'function exitBps() view returns(uint16)',
  'event ExitRateChanged(uint16 oldBps,uint16 newBps)',
  'event WalletsChanged(address indexed treasury,address indexed keeper,address indexed settler)',
  'function poolId() view returns (bytes32)',
  'function settled(bytes32) view returns (bool)',
  'function forwardFees()',
  'function settleBuilder(bytes32 batchId) payable',
  'function payResidual()',
  'function buyAndBurn(uint128 exitWei,uint128 builderWei,uint128 minOut,uint256 deadline) returns (uint256)',
  'event ExitPaid(uint256 gross,uint256 fee,uint256 net)',
  'event FeesForwarded(address indexed collector,uint256 amount)',
  'event ExitFeeReceived(uint256 buybackWei,uint256 residualWei)',
  'event BuilderRevenueReceived(bytes32 indexed batchId,uint256 buybackWei)',
  'event ResidualPaid(address indexed recipient,uint256 amountWei)',
  'event BoughtAndBurned(uint256 exitWei,uint256 builderWei,uint256 tokensBurned)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
])
const now = () => Math.floor(Date.now() / 1000)
const amount = (value, max = 2n ** 256n - 1n) => {
  check(
    typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value) <= max,
    'Invalid integer amount.',
  )
  return BigInt(value)
}
const keys = (obj, names) => {
  check(
    obj &&
      typeof obj === 'object' &&
      Object.keys(obj).sort().join(' ') === names.split(' ').sort().join(' ') &&
      names.split(' ').every((k) => Object.hasOwn(obj, k)),
    'Missing or unexpected request field.',
  )
}
const fn = (target, functionName, blockNumber, args = []) => ({
  abi,
  address: target,
  functionName,
  blockNumber,
  args,
})
async function canonical(client, blockNumber, expected) {
  const block = await client.getBlock({ blockNumber })
  check(block.number === blockNumber && block.hash === hash(expected), 'Canonical block changed.')
  return block
}
async function finalizedReceipt(client, txHash, limit) {
  const id = hash(txHash)
  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash: id }),
    client.getTransactionReceipt({ hash: id }),
  ])
  check(
    tx.hash === id &&
      tx.chainId === bscMainnet.id &&
      receipt.transactionHash === id &&
      receipt.status === 'success' &&
      tx.blockHash === receipt.blockHash &&
      tx.blockNumber === receipt.blockNumber &&
      tx.blockNumber > 0n &&
      tx.blockNumber <= limit &&
      tx.transactionIndex === receipt.transactionIndex &&
      address(tx.to) === address(receipt.to) &&
      address(tx.from) === address(receipt.from),
    'Missing, pending, reverted or unmatched transaction.',
  )
  const block = await canonical(client, receipt.blockNumber, receipt.blockHash)
  check(block.transactions[tx.transactionIndex] === id, 'Transaction is absent from its canonical block.')
  for (const log of receipt.logs)
    check(
      !log.removed &&
        log.transactionHash === id &&
        log.blockHash === block.hash &&
        log.blockNumber === block.number &&
        log.transactionIndex === receipt.transactionIndex,
      'Receipt log mismatch.',
    )
  return { tx, receipt, block }
}

export function bindFees(settings, manifest) {
  const config = pins(settings)
  const vault = manifest.vaults.find((v) => !v.asset.address && v.address === config.exitCollector)
  check(
    manifest.chainId === bscMainnet.id &&
      vault?.chainId === bscMainnet.id &&
      vault.exitBps > 0 &&
      vault.feeCollector === config.burner &&
      vault.collectorHash === config.codeHashes.burner &&
      BigInt(config.deploymentBlock) < vault.deployedBlock,
    'The published release must pin this fee-bearing native vault and collector.',
  )
  const maxSlippageBps = settings.maxSlippageBps
  if (maxSlippageBps !== undefined)
    check(
      Number.isInteger(maxSlippageBps) && maxSlippageBps >= 0 && maxSlippageBps < 10000,
      'Invalid slippage cap.',
    )
  const deliveryFrom = settings.deliveryFrom === undefined ? undefined : address(settings.deliveryFrom)
  if (deliveryFrom)
    check(
      ![config.builderSettler, config.burner, config.exitCollector].includes(deliveryFrom),
      'Use an independent funding source.',
    )
  return { settings, config, vault, maxSlippageBps, deliveryFrom }
}

export function feeOperations(client, binding, claims) {
  const { settings, config: c, vault, maxSlippageBps, deliveryFrom } = binding
  const read = (...args) => client.readContract(fn(...args))
  const claimFor = (id) => {
    const claim = claims.find((x) => x.batchId === hash(id))
    check(claim, 'Missing recorded builder evidence.')
    return claim.manifest
  }
  async function heads() {
    const [chain, latest, finalized] = await Promise.all([
      client.getChainId(),
      client.getBlock({ blockTag: 'latest' }),
      client.getBlock({ blockTag: 'finalized' }),
      attest(client, vault),
      canonical(client, BigInt(c.deploymentBlock), c.deploymentHash),
    ])
    check(
      chain === bscMainnet.id && latest.number >= finalized.number && finalized.number >= vault.deployedBlock,
      'Unexpected chain or finality.',
    )
    return { latest, finalized }
  }
  async function snapshot(block) {
    const at = block.number
    const state = { block: at, hash: block.hash, exitBps: await read(vault.address, 'exitBps', at) }
    await Promise.all([
      ...Object.entries(c.codeHashes).map(async ([key, pin]) => {
        const code = await client.getCode({ address: c[key], blockNumber: at })
        check(code && code !== '0x' && keccak256(code) === pin, 'Code mismatch for ' + key + '.')
      }),
      ...[
        'token',
        'router',
        'keeper',
        'exitCollector',
        'builderSettler',
        'residualRecipient',
        'factory',
        'hook',
        'poolId',
      ].map(async (key) => {
        const value = await read(['factory', 'hook', 'poolId'].includes(key) ? c.token : c.burner, key, at)
        check(
          (key === 'poolId' ? hash(value) : address(value)) === c[key],
          'Binding mismatch for ' + key + '.',
        )
      }),
      ...[
        'pendingFees',
        'reserve',
        'builderBudget',
        'exitBudget',
        'residualDue',
        'totalBurned',
        'totalSupply',
      ].map(async (k) => {
        const target = ['pendingFees', 'reserve'].includes(k)
          ? vault.address
          : k === 'totalSupply'
            ? c.token
            : c.burner
        state[k] = await read(target, k, at)
      }),
      ...[
        ['vaultBalance', vault.address],
        ['collectorBalance', c.burner],
      ].map(async ([key, target]) => {
        state[key] = await client.getBalance({ address: target, blockNumber: at })
      }),
    ])
    check(
      state.vaultBalance >= state.reserve + state.pendingFees &&
        state.collectorBalance >= state.builderBudget + state.exitBudget + state.residualDue,
      'Insufficient backing for recorded balances.',
    )
    await canonical(client, at, block.hash)
    return state
  }
  async function status() {
    const { latest, finalized } = await heads()
    const confirmed = await snapshot(finalized)
    const current = latest.hash === finalized.hash ? confirmed : await snapshot(latest)
    return {
      vault: vault.address,
      collector: c.burner,
      exitBps: current.exitBps,
      confirmed,
      current,
      recordedClaims: claims.length,
    }
  }
  async function checkDelivery(manifest, limit, recipient = c.builderSettler) {
    check(deliveryFrom, 'Pin deliveryFrom before crediting builder revenue.')
    const { tx, block } = await finalizedReceipt(client, manifest.bridgeHash, limit)
    check(
      address(tx.from) === deliveryFrom &&
        address(tx.to) === recipient &&
        tx.input === '0x' &&
        tx.value === BigInt(manifest.bnbWei) &&
        block.timestamp * 1000n >= BigInt(manifest.claimTimeMs),
      'Expected the exact finalized native BNB delivery to the builder settler.',
    )
    return block.number
  }

  async function action(request, reference, limit) {
    const sender = address(request.sender)
    const base = { sender, action: request.action, target: c.burner, args: [], value: 0n }
    switch (request.action) {
      case 'forward':
        keys(request, 'action sender')
        return { ...base, target: vault.address, method: 'forwardFees' }
      case 'residual':
        keys(request, 'action sender')
        return { ...base, method: 'payResidual' }
      case 'settle': {
        keys(request, 'action sender batchId')
        check(sender === c.builderSettler, 'Only the builder settler may credit this batch.')
        const id = hash(request.batchId),
          manifest = claimFor(id)
        const delivered = await checkDelivery(manifest, limit)
        return { ...base, method: 'settleBuilder', args: [id], value: BigInt(manifest.bnbWei), delivered }
      }
      case 'burn': {
        keys(request, 'action sender exitWei builderWei quote')
        check(sender === c.keeper, 'Only the pinned keeper may execute a burn.')
        const max = 2n ** 128n - 1n
        const exit = amount(request.exitWei, max),
          builder = amount(request.builderWei, max),
          input = exit + builder
        const q = request.quote
        keys(q, 'chainId poolId amountInWei tokensOut slippageBps block hash deadline evidenceHash')
        hash(q.evidenceHash)
        check(
          q.chainId === bscMainnet.id &&
            hash(q.poolId) === c.poolId &&
            input > 0n &&
            input <= max &&
            input === amount(q.amountInWei, max),
          'Quote does not match the BNB amount and pool.',
        )
        check(
          Number.isInteger(q.slippageBps) && q.slippageBps >= 0 && q.slippageBps <= maxSlippageBps,
          'Missing or exceeded slippage cap.',
        )
        const quotedAt = await canonical(client, amount(q.block), q.hash)
        check(
          Number.isSafeInteger(q.deadline) &&
            quotedAt.number >= vault.deployedBlock &&
            quotedAt.number <= reference.number &&
            quotedAt.timestamp <= reference.timestamp &&
            BigInt(q.deadline) > reference.timestamp &&
            BigInt(q.deadline) <= quotedAt.timestamp + 300n,
          'Quote expired or outside the five-minute window.',
        )
        const floor = (amount(q.tokensOut, max) * (10000n - BigInt(q.slippageBps)) + 9999n) / 10000n
        check(floor > 0n, 'Quote must include a positive output.')
        return { ...base, method: 'buyAndBurn', args: [exit, builder, floor, BigInt(q.deadline)] }
      }
      default:
        throw Error('Choose forward, residual, settle or burn.')
    }
  }

  const transaction = (op, nonce) => ({
    chainId: bscMainnet.id,
    from: op.sender,
    to: op.target,
    nonce,
    value: toHex(op.value),
    data: encodeFunctionData({ abi, functionName: op.method, args: op.args }),
  })
  async function prepare(request) {
    const { latest, finalized } = await heads()
    const [state, op] = await Promise.all([snapshot(latest), action(request, latest, finalized.number)])
    const at = latest.number
    const account = op.sender
    const [code, nonce, pending, balance] = await Promise.all([
      client.getCode({ address: account, blockNumber: at }),
      client.getTransactionCount({ address: account, blockNumber: at }),
      client.getTransactionCount({ address: account, blockTag: 'pending' }),
      client.getBalance({ address: account, blockNumber: at }),
    ])
    check((!code || code === '0x') && nonce === pending, 'Use a direct wallet with no pending transactions.')
    const review = { action: op.action }
    if (op.action === 'forward') {
      check(state.pendingFees > 0n, 'There are no accrued exit fees.')
      Object.assign(review, { pendingFeesWei: state.pendingFees, collector: c.burner })
    } else if (op.action === 'residual') {
      check(state.residualDue > 0n, 'No residual payment is due.')
      Object.assign(review, { residualWei: state.residualDue, recipient: c.residualRecipient })
    } else if (op.action === 'settle') {
      check(!(await read(c.burner, 'settled', at, op.args)), 'The batch is already credited.')
      Object.assign(review, { batchId: op.args[0], creditWei: op.value, deliveryBlock: op.delivered })
    } else {
      check(
        op.args[0] <= state.exitBudget && op.args[1] <= state.builderBudget,
        'Requested burn exceeds one or both budgets.',
      )
      check(BigInt(now()) < op.args[3], 'Quote expired.')
      Object.assign(review, {
        exitWei: op.args[0],
        builderWei: op.args[1],
        minTokens: op.args[2],
        deadline: op.args[3],
        token: c.token,
      })
    }
    const unsigned = transaction(op, nonce)
    const call = { account, to: op.target, value: op.value, data: unsigned.data, blockNumber: at }
    const [simulation, gas, price] = await Promise.all([
      client.call(call),
      client.estimateGas(call),
      client.getGasPrice(),
    ])
    check(
      gas > 0n && price > 0n && balance >= gas * price + op.value,
      'Insufficient funds for value and estimated gas.',
    )
    if (op.action === 'burn') {
      const burned = decodeFunctionResult({ abi, functionName: op.method, data: simulation.data })
      check(
        burned >= review.minTokens && BigInt(now()) < op.args[3],
        'Simulation missed the quote floor or expired.',
      )
      review.simulatedTokens = burned
    }
    await Promise.all([
      canonical(client, at, latest.hash),
      canonical(client, finalized.number, finalized.hash),
    ])
    check(
      (await client.getTransactionCount({ address: account, blockTag: 'pending' })) === nonce,
      'Sender nonce changed.',
    )
    return {
      block: at,
      blockHash: latest.hash,
      request,
      review,
      unsigned,
      estimatedGas: gas,
      estimatedGasPriceWei: price,
    }
  }

  const single = (receipt, target, name) => {
    const matches = parseEventLogs({
      abi,
      logs: receipt.logs.filter((l) => address(l.address) === target),
      eventName: name,
      strict: true,
    })
    check(matches.length === 1, 'Expected one ' + name + ' event from the pinned contract.')
    return matches[0].args
  }
  async function verify(plan, transactionHash) {
    const { finalized } = await heads()
    const { tx, receipt, block } = await finalizedReceipt(client, transactionHash, finalized.number)
    const reference = await canonical(client, amount(String(plan.block)), plan.blockHash)
    check(
      reference.number >= vault.deployedBlock && reference.number < block.number,
      'Invalid preparation block.',
    )
    const op = await action(plan.request, reference, reference.number)
    const expected = transaction(op, tx.nonce)
    check(
      Object.keys(expected).every((k) => plan.unsigned[k] === expected[k]) &&
        address(tx.from) === op.sender &&
        address(tx.to) === op.target &&
        tx.input === expected.data &&
        tx.value === op.value,
      'Receipt does not match the prepared transaction.',
    )
    const state = await snapshot(block)
    let result
    if (op.action === 'forward') {
      const { collector, amount: sent } = single(receipt, vault.address, 'FeesForwarded')
      const { buybackWei, residualWei } = single(receipt, c.burner, 'ExitFeeReceived')
      check(
        address(collector) === c.burner &&
          sent > 0n &&
          sent === buybackWei + residualWei &&
          buybackWei >= sent / 2n &&
          buybackWei <= (sent + 1n) / 2n,
        'Forwarded fee event mismatch.',
      )
      result = {
        sentWei: sent,
        buybackWei,
        residualWei,
        changedSincePreparation: sent !== BigInt(plan.review.pendingFeesWei),
      }
    } else if (op.action === 'residual') {
      const { recipient, amountWei } = single(receipt, c.burner, 'ResidualPaid')
      check(address(recipient) === c.residualRecipient && amountWei > 0n, 'Residual payment mismatch.')
      result = {
        recipient,
        amountWei,
        changedSincePreparation: amountWei !== BigInt(plan.review.residualWei),
      }
    } else if (op.action === 'settle') {
      const { batchId, buybackWei } = single(receipt, c.burner, 'BuilderRevenueReceived')
      check(
        batchId === op.args[0] &&
          buybackWei === op.value &&
          (await read(c.burner, 'settled', block.number, op.args)),
        'Builder credit mismatch.',
      )
      result = { batchId, buybackWei }
    } else {
      const { exitWei, builderWei, tokensBurned } = single(receipt, c.burner, 'BoughtAndBurned')
      const burns = parseEventLogs({
        abi,
        logs: receipt.logs.filter((l) => address(l.address) === c.token),
        eventName: 'Transfer',
        strict: true,
      }).filter((e) => e.args.to === zeroAddress && address(e.args.from) === c.burner)
      check(
        exitWei === op.args[0] &&
          builderWei === op.args[1] &&
          tokensBurned >= op.args[2] &&
          block.timestamp <= op.args[3] &&
          burns.length === 1 &&
          burns[0].args.value === tokensBurned,
        'Matching token destruction is missing.',
      )
      result = { exitWei, builderWei, tokensBurned }
    }
    await canonical(client, finalized.number, finalized.hash)
    return {
      action: op.action,
      transaction: tx.hash,
      block: block.number,
      blockHash: block.hash,
      result,
      atEndOfBlock: state,
    }
  }

  async function audit() {
    const { finalized } = await heads()
    const checkpoint = { block: finalized.number.toString(), hash: finalized.hash }
    const [state, report] = await Promise.all([
      snapshot(finalized),
      auditRevenue(settings, claims, checkpoint, client),
    ])
    let gross = 0n,
      assessed = 0n,
      delivered = 0n,
      forwarded = 0n,
      verifiedCredits = 0n
    const events = (names) => abi.filter((x) => x.type === 'event' && names.includes(x.name))
    let rate = vault.exitBps,
      settler = c.builderSettler
    const vaultEvents = events(['ExitPaid', 'FeesForwarded', 'ExitRateChanged'])
    const burnerEvents = events(['ExitFeeReceived', 'BuilderRevenueReceived', 'WalletsChanged'])
    const known = new Set()
    for (let start = BigInt(c.deploymentBlock); start <= finalized.number; start += 1000n) {
      const range = {
        fromBlock: start,
        toBlock: start + 999n < finalized.number ? start + 999n : finalized.number,
        strict: true,
      }
      const [vaultLogs, burnerLogs] = await Promise.all([
        client.getLogs({ ...range, address: vault.address, events: vaultEvents }),
        client.getLogs({ ...range, address: c.burner, events: burnerEvents }),
      ])
      const payments = new Map()
      const account = (log, target) => {
        const key = hash(log.blockHash) + ':' + log.logIndex
        check(
          address(log.address) === target &&
            !log.removed &&
            Number.isInteger(log.logIndex) &&
            log.logIndex >= 0 &&
            log.blockNumber >= range.fromBlock &&
            log.blockNumber <= range.toBlock &&
            !known.has(key),
          'Invalid or duplicate accounting event.',
        )
        known.add(key)
        return hash(log.transactionHash)
      }
      for (const log of burnerLogs) {
        const id = account(log, c.burner)
        if (log.eventName === 'WalletsChanged') {
          settler = address(log.args.settler)
          continue
        }
        if (log.eventName === 'ExitFeeReceived') {
          payments.set(id, (payments.get(id) ?? 0n) + log.args.buybackWei + log.args.residualWei)
        } else {
          const manifest = claimFor(log.args.batchId)
          await checkDelivery(manifest, log.blockNumber - 1n, settler)
          const { tx } = await finalizedReceipt(client, id, finalized.number)
          check(
            address(tx.to) === c.burner &&
              address(tx.from) === settler &&
              tx.value === BigInt(manifest.bnbWei) &&
              tx.input ===
                encodeFunctionData({ abi, functionName: 'settleBuilder', args: [log.args.batchId] }),
            'Builder settlement lacks a matched transaction.',
          )
          verifiedCredits += tx.value
        }
      }
      for (const log of vaultLogs) {
        const id = account(log, vault.address)
        const a = log.args
        if (log.eventName === 'ExitRateChanged') {
          check(rate === a.oldBps && a.newBps < 10000, 'Unexpected fee history.')
          rate = a.newBps
          continue
        }
        if (log.eventName === 'ExitPaid') {
          check(
            a.gross > 0n && a.fee === (a.gross * BigInt(rate)) / 10000n && a.gross === a.net + a.fee,
            'Incorrect exit fee or payout.',
          )
          gross += a.gross
          assessed += a.fee
          delivered += a.net
        } else {
          check(
            address(a.collector) === c.burner && a.amount > 0n && payments.get(id) >= a.amount,
            'Fee forwarding is unpaired.',
          )
          payments.set(id, payments.get(id) - a.amount)
          forwarded += a.amount
        }
      }
      check(
        [...payments.values()].every((n) => n === 0n),
        'An allocation has no matching vault payment.',
      )
    }
    check(
      rate === state.exitBps &&
        settler === c.builderSettler &&
        assessed === forwarded + state.pendingFees &&
        forwarded === report.collector.fees &&
        verifiedCredits === report.collector.builderReceived,
      'Vault and collector totals do not reconcile.',
    )
    await canonical(client, finalized.number, finalized.hash)
    return {
      ...report,
      vault: vault.address,
      exits: { gross, assessed, delivered, forwarded, pending: state.pendingFees },
      verifiedBuilderDeliveryWei: verifiedCredits,
    }
  }
  return { prepare, verify, status, audit }
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
async function main(args) {
  const [command, path, journalPath, inputPath, tx] = args
  const counts = { status: 3, audit: 3, prepare: 4, verify: 5 }
  check(
    Object.hasOwn(counts, command) && args.length === counts[command] && journalPath !== ':memory:',
    'Use status|audit CONFIG JOURNAL, prepare CONFIG JOURNAL REQUEST, or verify CONFIG JOURNAL PLAN TXHASH.',
  )
  const settings = readJson(path)
  const manifest = parseManifest(readJson(new URL('../src/privacy/config.json', import.meta.url)))
  const binding = bindFees(settings, manifest)
  const journal = openRevenueJournal(settings, journalPath, true)
  try {
    const client = auditClient(command === 'audit' ? process.env.BSC_ARCHIVE_RPC_URL : '')
    const operations = feeOperations(client, binding, journal.list())
    const result = await operations[command](inputPath ? readJson(inputPath) : undefined, tx)
    console.log(
      JSON.stringify(result, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2),
    )
  } finally {
    journal.close()
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.shortMessage ?? error.message, 'No transaction was sent.')
    process.exitCode = 1
  })
}
