import { auditClient } from './bsc-audit.mjs'
// Read-only FeeBurner replay, using the complete log range through an independently
// selected block. No transaction requests or signer configuration.
import { keccak256, parseAbi, zeroAddress } from 'viem'
import { address, check, hash, pins } from './revenue-claims.mjs'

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
  ...['builderBudget', 'exitBudget', 'residualDue', 'totalBurned', 'totalSupply'].map(
    (n) => 'function ' + n + '() view returns (uint256)',
  ),
  'function poolId() view returns (bytes32)',
  'event WalletsChanged(address indexed treasury,address indexed keeper,address indexed settler)',
  'event ExitFeeReceived(uint256 buybackWei,uint256 residualWei)',
  'event BuilderRevenueReceived(bytes32 indexed batchId,uint256 buybackWei)',
  'event ResidualPaid(address indexed recipient,uint256 amountWei)',
  'event BoughtAndBurned(uint256 exitWei,uint256 builderWei,uint256 tokensBurned)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
])
const events = abi.filter((item) => item.type === 'event')
const tokenTransfer = events.find((e) => e.name === 'Transfer')
const feeEvents = events.filter((e) => e.name !== 'Transfer')
const sum = (rows, name) => rows.reduce((acc, row) => acc + BigInt(row.manifest[name]), 0n)
export function reconcile(config, claims, logs, beforeSupply, snapshot) {
  const batches = new Map(claims.map((c) => [c.batchId, c.manifest]))
  const pending = new Set(batches.keys())
  let treasury = config.residualRecipient
  let fees = 0n,
    builderReceived = 0n,
    exitSpent = 0n,
    builderSpent = 0n,
    paid = 0n,
    burned = 0n,
    minted = 0n,
    totalDestroyed = 0n
  const receipts = []
  const transfers = new Map()
  const observed = new Set()
  for (const {
    address: emitter,
    eventName,
    args,
    blockHash,
    blockNumber,
    transactionHash,
    logIndex,
    removed,
  } of logs) {
    const tx = hash(transactionHash)
    const key = hash(blockHash) + ':' + logIndex
    check(
      !removed && Number.isSafeInteger(logIndex) && logIndex >= 0 && !observed.has(key),
      'Duplicate or removed event.',
    )
    observed.add(key)
    if (eventName === 'Transfer') {
      check(address(emitter) === config.token, 'Unexpected token event.')
      if (args.from === zeroAddress) minted += args.value
      if (args.to === zeroAddress) {
        totalDestroyed += args.value
        if (args.value > 0n && args.from !== zeroAddress && address(args.from) === config.burner) {
          const bid = tx + ':' + args.value
          transfers.set(bid, (transfers.get(bid) ?? 0) + 1)
        }
      }
      continue
    }
    check(address(emitter) === config.burner, 'Unexpected fee event.')
    if (eventName === 'WalletsChanged') {
      treasury = address(args.treasury)
      continue
    }
    if (eventName === 'ExitFeeReceived') {
      const next = fees + args.buybackWei + args.residualWei
      check(
        next > fees && args.buybackWei === (next + 1n) / 2n - (fees + 1n) / 2n,
        'Exit fee split mismatch.',
      )
      fees = next
    } else if (eventName === 'BuilderRevenueReceived') {
      const batchId = hash(args.batchId)
      check(
        pending.delete(batchId) && args.buybackWei === BigInt(batches.get(batchId).bnbWei),
        'Unknown, repeated or mismatched builder settlement.',
      )
      builderReceived += args.buybackWei
    } else if (eventName === 'ResidualPaid') {
      check(
        address(args.recipient) === treasury && args.amountWei > 0n && args.amountWei === fees / 2n - paid,
        'Invalid residual payout.',
      )
      paid += args.amountWei
    } else if (eventName === 'BoughtAndBurned') {
      exitSpent += args.exitWei
      builderSpent += args.builderWei
      const bid = tx + ':' + args.tokensBurned
      check(
        args.exitWei + args.builderWei > 0n && args.tokensBurned > 0n && transfers.get(bid) > 0,
        'Missing matching token burn in this transaction.',
      )
      transfers.set(bid, transfers.get(bid) - 1)
      check(exitSpent <= (fees + 1n) / 2n && builderSpent <= builderReceived, 'Burn exceeds recorded funds.')
      burned += args.tokensBurned
      receipts.push({
        tx,
        blockNumber,
        logIndex,
        exitWei: args.exitWei,
        builderWei: args.builderWei,
        tokensBurned: args.tokensBurned,
      })
    } else throw Error('Unexpected event.')
  }
  check(
    [...transfers.values()].every((n) => n === 0),
    'Unaccounted burner transfer.',
  )
  check(
    beforeSupply + minted - totalDestroyed === snapshot.totalSupply && burned === snapshot.totalBurned,
    'Token supply or burn counter mismatch.',
  )
  check(treasury === config.residualRecipient, 'Treasury history mismatch.')
  const exitBudget = (fees + 1n) / 2n - exitSpent,
    builderBudget = builderReceived - builderSpent,
    residualDue = fees / 2n - paid
  check(
    exitBudget === snapshot.exitBudget &&
      builderBudget === snapshot.builderBudget &&
      residualDue === snapshot.residualDue,
    'Burner balances do not reconcile.',
  )
  return {
    suppliedEvidence: {
      batches: claims.length,
      builderMicro: sum(claims, 'builderMicro'),
      convertedWei: sum(claims, 'bnbWei'),
      separateCostMicro: sum(claims, 'costMicro'),
      separateCostWei: sum(claims, 'costWei'),
    },
    pendingBatchIds: [...pending],
    pendingCreditWei: sum(claims, 'bnbWei') - builderReceived,
    collector: {
      fees,
      exitAllocatedWei: (fees + 1n) / 2n,
      builderReceived,
      exitSpent,
      builderSpent,
      exitBudget,
      builderBudget,
      residualDue,
      paid,
    },
    token: {
      beforeSupply,
      afterSupply: snapshot.totalSupply,
      minted,
      otherBurns: totalDestroyed - burned,
      burned,
    },
    receipts,
  }
}
export async function auditRevenue(settings, claims, checkpoint, client) {
  const config = pins(settings)
  const from = BigInt(config.deploymentBlock)
  check(
    typeof checkpoint.block === 'string' && /^[1-9][0-9]{0,19}$/.test(checkpoint.block),
    'Invalid checkpoint.',
  )
  const to = BigInt(checkpoint.block)
  const anchor = hash(checkpoint.hash)
  check(to >= from, 'Checkpoint predates deployment.')
  client ??= auditClient()
  const verify = async (blockNumber, expected) => {
    const block = await client.getBlock({ blockNumber })
    check(block.number === blockNumber && block.hash === expected, 'Chain checkpoint changed.')
  }
  check((await client.getChainId()) === config.chainId, 'Unexpected chain.')
  await Promise.all([verify(from, config.deploymentHash), verify(to, anchor)])
  const [prior, deployed] = await Promise.all([
    client.getCode({ address: config.burner, blockNumber: from - 1n }),
    client.getCode({ address: config.burner, blockNumber: from }),
  ])
  check(!prior || prior === '0x', 'Deployment block starts too late.')
  check(
    deployed && deployed !== '0x' && keccak256(deployed) === config.codeHashes.burner,
    'Unexpected deployed burner bytecode.',
  )
  const read = (target, functionName, blockNumber = to) =>
    client.readContract({ address: config[target], abi, functionName, blockNumber })
  const fields = ['builderBudget', 'exitBudget', 'residualDue', 'totalBurned', 'totalSupply']
  const [beforeSupply, values] = await Promise.all([
    read('token', 'totalSupply', from - 1n),
    Promise.all(fields.map((name) => read(name === 'totalSupply' ? 'token' : 'burner', name))),
    ...Object.keys(config.codeHashes).map(async (name) => {
      const code = await client.getCode({ address: config[name], blockNumber: to })
      check(
        code && code !== '0x' && keccak256(code) === config.codeHashes[name],
        'Unexpected ' + name + ' bytecode.',
      )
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
    ].map(async (name) => {
      const result = await read(['factory', 'hook', 'poolId'].includes(name) ? 'token' : 'burner', name)
      check(
        (name === 'poolId' ? hash(result) : address(result)) === config[name],
        'Unexpected ' + name + ' on chain.',
      )
    }),
  ])
  const snapshot = Object.fromEntries(fields.map((key, i) => [key, values[i]]))
  const logs = []
  for (let start = from; start <= to; start += 1000n) {
    const range = { fromBlock: start, toBlock: start + 999n < to ? start + 999n : to, strict: true }
    const ranges = await Promise.all([
      client.getLogs({ ...range, address: config.burner, events: feeEvents }),
      client.getLogs({ ...range, address: config.token, event: tokenTransfer, args: { from: zeroAddress } }),
      client.getLogs({ ...range, address: config.token, event: tokenTransfer, args: { to: zeroAddress } }),
    ])
    const page = ranges.flat()
    check(
      page.every((e) => e.blockNumber >= range.fromBlock && e.blockNumber <= range.toBlock),
      'Invalid log interval.',
    )
    page.sort((a, b) =>
      a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
    )
    logs.push(...page)
  }
  await verify(to, anchor)
  return {
    chainId: config.chainId,
    block: to,
    hash: anchor,
    burner: config.burner,
    token: config.token,
    ...reconcile(config, claims, logs, beforeSupply, snapshot),
  }
}
