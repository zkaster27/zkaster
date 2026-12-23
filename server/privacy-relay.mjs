// This signer only pays gas for a canonical, proof-bound call to a pinned vault.
// The journal reserves a nonce and its worst-case gas cost before broadcast.
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
} from 'viem'
import { attest } from '../src/privacy/attestation.ts'
import { vaultAbi } from '../src/privacy/abi.ts'
import { SettlementError } from './service-error.mjs'

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
const DAY = 86400000
const check = (c, status = 400) => {
  if (!c)
    throw new SettlementError(
      status,
      status === 400
        ? 'Invalid relay request.'
        : 'Relay unavailable. Check the original submission before trying again.',
    )
}
const hashTypes = [
  { type: 'uint256' },
  { type: 'address' },
  { type: 'address' },
  { type: 'bytes' },
  { type: 'bytes' },
]
function parse(manifest, body) {
  check(
    body &&
      Object.keys(body).sort().join(',') === 'data,vault' &&
      typeof body.vault === 'string' &&
      isAddress(body.vault),
  )
  const v = manifest.vaults.find((v) => v.address === getAddress(body.vault))
  const data = body.data
  check(
    v &&
      manifest.relayAddress &&
      typeof data === 'string' &&
      data.length <= 2500 &&
      /^0x([a-f0-9]{2})+$/i.test(data),
  )
  let args
  try {
    const decoded = decodeFunctionData({ abi: vaultAbi, data })
    check(decoded.functionName === 'transact')
    args = decoded.args
    check(
      encodeFunctionData({ abi: vaultAbi, functionName: 'transact', args }).toLowerCase() ===
        data.toLowerCase(),
    )
  } catch {
    check(false)
  }
  const [, , , s, cipher1, cipher2] = args
  check(!s[7] && s[0] && s[1] && s[1] !== s[8] && s.every((v) => v < FIELD))
  check(s[4] ? !s[3] && s[5] > 0n && s[5] < 1n << 160n && s[4] < 1n << 128n : !s[5] && s[3])
  check(
    (s[2] ? 274 : 2) === cipher1.length && (s[3] ? 274 : s[4] && v.feeCollector ? 6 : 2) === cipher2.length,
  )
  check(
    s[6] ===
      BigInt(
        keccak256(
          encodeAbiParameters(hashTypes, [
            BigInt(v.chainId),
            v.address,
            manifest.relayAddress,
            cipher1,
            cipher2,
          ]),
        ),
      ) %
        FIELD,
  )
  const id = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes' }], [v.deploy, data]))
  return { v, data, id }
}
export function createRelay({ db, client, account, manifest, perTransaction, perDay, now = Date.now }) {
  if (
    account &&
    (account.address !== manifest.relayAddress ||
      typeof perDay !== 'bigint' ||
      typeof perTransaction !== 'bigint' ||
      perTransaction <= 0n ||
      perDay < perTransaction ||
      perDay >= 1n << 256n)
  )
    throw Error('Invalid relay configuration.')
  db.exec(`CREATE TABLE IF NOT EXISTS sponsored(
  id TEXT PRIMARY KEY, signer TEXT NOT NULL, nonce INTEGER NOT NULL, hash TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL, cost TEXT NOT NULL, pending INTEGER NOT NULL, serialized TEXT,
  UNIQUE(signer,nonce)) STRICT;
  CREATE INDEX IF NOT EXISTS relay_cost ON sponsored(signer,created);
  CREATE UNIQUE INDEX IF NOT EXISTS relay_flight ON sponsored(signer) WHERE pending=1;`)
  const lookup = db.prepare('SELECT hash FROM sponsored WHERE id=?')
  const active = db.prepare('SELECT * FROM sponsored WHERE signer=? AND pending=1')
  const spent = db.prepare('SELECT cost FROM sponsored WHERE signer=? AND created>?')
  const submit = db.prepare('INSERT INTO sponsored VALUES(?,?,?,?,?,?,1,?)')
  const finish = db.prepare('UPDATE sponsored SET pending=0,serialized=NULL WHERE id=? AND hash=?')
  function budget() {
    let total = 0n
    for (const row of spent.iterate(account.address, now() - DAY)) total += BigInt(row.cost)
    return perDay - total
  }
  async function transmit(serialized, hash) {
    check(keccak256(serialized) === hash, 503)
    // A lost RPC response cannot invalidate the deterministic transaction hash.
    const result = await client.sendRawTransaction({ serializedTransaction: serialized }).catch(() => null)
    check(!result || result === hash, 503)
  }
  async function reconcile(retry = true) {
    const row = active.get(account.address)
    if (!row) return
    const receipt = await client.getTransactionReceipt({ hash: row.hash }).catch((e) => {
      if (e.name !== 'TransactionReceiptNotFoundError') throw e
      return null
    })
    if (receipt) {
      const [block, head] = await Promise.all([
        client.getBlock({ blockNumber: receipt.blockNumber }),
        client.getBlock({ blockTag: 'latest' }),
      ])
      check(
        receipt.transactionHash === row.hash &&
          getAddress(receipt.from) === account.address &&
          block.hash === receipt.blockHash &&
          head.number >= receipt.blockNumber,
        503,
      )
      finish.run(row.id, row.hash)
      return
    }
    if (retry && now() >= row.created + 25000) {
      const count = await client.getTransactionCount({ address: account.address, blockTag: 'latest' })
      if (count === row.nonce && (await client.getChainId()) === manifest.chainId)
        await transmit(row.serialized, row.hash)
    }
  }
  let busy = false
  async function request(action, body) {
    const { v, data, id } = parse(manifest, body)
    const previous = lookup.get(id)
    if (action === 'receipt') return { hash: previous?.hash ?? null }
    check(action === 'relay' && account, 503)
    if (busy && previous) return { hash: previous.hash }
    check(!busy, 429)
    busy = true
    try {
      await reconcile()
      if (previous) return { hash: previous.hash }
      check(!active.get(account.address) && budget() > 0n, 503)
      await attest(client, v)
      const address = account.address
      const call = { account: address, to: v.address, data, value: 0n, blockTag: 'pending' }
      const [nonce, pending, price, balance, gasUsed] = await Promise.all([
        client.getTransactionCount({ address, blockTag: 'latest' }),
        client.getTransactionCount({ address, blockTag: 'pending' }),
        client.getGasPrice(),
        client.getBalance({ address, blockTag: 'pending' }),
        client.estimateGas(call),
        client.call(call),
      ])
      check(nonce === pending && price > 0n && gasUsed > 0n, 503)
      const gas = (gasUsed * 125n + 99n) / 100n,
        gasPrice = (price * 125n + 99n) / 100n,
        cost = gas * gasPrice
      check(
        cost <= perTransaction &&
          cost <= budget() &&
          balance >= cost &&
          (await client.getChainId()) === v.chainId,
        503,
      )
      const serialized = await account.signTransaction({
        type: 'legacy',
        chainId: v.chainId,
        to: v.address,
        data,
        value: 0n,
        gas,
        gasPrice,
        nonce,
      })
      const hash = keccak256(serialized)
      db.exec('BEGIN IMMEDIATE')
      try {
        check(!active.get(address) && cost <= budget(), 503)
        submit.run(id, address, nonce, hash, now(), String(cost), serialized)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      await transmit(serialized, hash)
      return { hash }
    } finally {
      busy = false
    }
  }
  return {
    ready: () => !!account && !busy && !active.get(account.address) && budget() > 0n,
    waiting: () => !!account && (busy || !!active.get(account.address)),
    request,
    async tick(retry = true) {
      if (busy || !account || !active.get(account.address)) return
      busy = true
      try {
        await reconcile(retry)
      } finally {
        busy = false
      }
    },
  }
}
