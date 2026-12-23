// Real viem signatures, pinned StealthVault, SQLite and disposable Anvil only.
// AccountingProof binds the test signals. The Groth16 browser rehearsal tests
// the production proof format separately, without the fault injection here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import {
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  zeroAddress,
  zeroHash,
} from 'viem'
import { operator, relayer, disposable, env, withAnvil } from '../contracts/scripts/with-anvil.mjs'
import { createRelay } from '../server/privacy-relay.mjs'
import { vaultAbi } from '../src/privacy/abi.ts'
import { FIELD, vaultContext } from '../src/privacy/model.ts'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
execFileSync('forge', ['build', 'test/StealthVault.t.sol', '--offline', '--threads', '1', '--quiet'], {
  cwd: 'contracts',
  env: { ...env, RAYON_NUM_THREADS: '1' },
})

const chainId = 31337
const day = 86400000
const fixtureGas = 6000001n,
  fixturePrice = 2000000001n
const padded = (n) => (125n * n + 99n) / 100n
const cost = padded(fixtureGas) * padded(fixturePrice)
const target = disposable().address
const ciphertext = (byte) => '0x' + byte.repeat(136)
const artifact = (name, file = name) =>
  JSON.parse(readFileSync('contracts/out/' + file + '.sol/' + name + '.json', 'utf8'))
const encode = (args) => encodeFunctionData({ abi: vaultAbi, functionName: 'transact', args })
const status = (code) => (error) => error.status === code

async function run(rpc) {
  assert.equal(await rpc.getChainId(), chainId)
  assert.match(rpc.transport.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const mine = async (sent) => {
    const receipt = await rpc.waitForTransactionReceipt({ hash: await sent, timeout: 30000 })
    assert.equal(receipt.status, 'success')
    return receipt
  }
  async function deploy(compiled, args = []) {
    const receipt = await mine(
      rpc.deployContract({ account: operator, abi: compiled.abi, bytecode: compiled.bytecode.object, args }),
    )
    const address = getAddress(receipt.contractAddress)
    const [code, tx] = await Promise.all([
      rpc.getCode({ address }),
      rpc.getTransaction({ hash: receipt.transactionHash }),
    ])
    return {
      address,
      deploy: receipt.transactionHash,
      runtimeHash: keccak256(code),
      creationInputHash: keccak256(tx.input),
      deployedBlock: receipt.blockNumber,
      blockHash: receipt.blockHash,
    }
  }
  const proof = await deploy(artifact('AccountingProof', 'StealthVault.t'))
  const compiled = artifact('StealthVault')
  const v = {
    ...(await deploy(compiled, [
      proof.address,
      proof.runtimeHash,
      zeroAddress,
      zeroHash,
      zeroAddress,
      zeroHash,
      0,
      BigInt(chainId),
    ])),
    chainId,
    asset: { symbol: 'BNB', decimals: 18 },
    exitBps: 0,
    verifier: proof.address,
    verifierHash: proof.runtimeHash,
  }
  const vault = v.address,
    signer = relayer.address
  const manifest = { chainId, vaults: [v], relayAddress: signer }
  const read = (functionName, ...args) =>
    rpc.readContract({ address: vault, abi: compiled.abi, functionName, args })
  function payload(signals, changeData = '0x', recipientData = '0x', submitter = signer, domain = chainId) {
    const s = [...signals]
    s[6] = vaultContext({ vault, submitter, chainId: domain, changeData, recipientData })
    const digest = keccak256(encodeAbiParameters([{ type: 'uint256[9]' }], [s]))
    const args = [
      [BigInt(digest), 0n],
      [
        [0n, 0n],
        [0n, 0n],
      ],
      [0n, 0n],
      s,
      changeData,
      recipientData,
    ]
    return { args, body: { vault, data: encode(args) } }
  }
  const amount = 10000n
  const deposit = payload([0n, 0n, 0n, 1n, 0n, 0n, 0n, amount, 0n], '0x', ciphertext('11'), operator.address)
  await mine(rpc.sendTransaction({ account: operator, to: vault, value: amount, data: deposit.body.data }))
  const root = await read('root')
  const sendSignals = [root, 101n, 2n, 3n, 0n, 0n, 0n, 0n, 0n]
  const send = (s = sendSignals, who = signer, domain = chainId) =>
    payload(s, ciphertext('22'), ciphertext('33'), who, domain).body
  const first = send()
  const distinct = send([root, 101n, 4n, 5n, 0n, 0n, 0n, 0n, 0n])
  const folder = mkdtempSync(join(tmpdir(), 'stealth-relay-only-'))
  const file = join(folder, 'relay.sqlite')
  const connections = new Set()
  const open = () => {
    const db = new DatabaseSync(file, { timeout: 3000 })
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    connections.add(db)
    return db
  }
  const close = (db) => {
    db.close()
    connections.delete(db)
  }
  let db = open()
  const rows = () => db.prepare('SELECT * FROM sponsored ORDER BY nonce').all()
  let clock = Date.now()
  const started = clock
  let fault = 'before'
  const reserved = Promise.withResolvers(),
    release = Promise.withResolvers()
  const attempts = [],
    signed = [],
    simulations = []
  const account = {
    address: signer,
    async signTransaction(tx) {
      const serialized = await relayer.signTransaction(tx)
      signed.push({ tx, hash: keccak256(serialized) })
      return serialized
    },
  }
  const checkCall = (request) => {
    assert.equal(request.account, signer)
    assert.equal(request.to, vault)
    assert.equal(request.value, 0n)
    assert.equal(request.blockTag, 'pending')
  }
  const client = {
    ...rpc,
    getGasPrice: async () => fixturePrice,
    async estimateGas(request) {
      checkCall(request)
      const gas = await rpc.estimateGas(request)
      assert(gas > 0n && gas <= fixtureGas)
      return fixtureGas
    },
    async call(request) {
      checkCall(request)
      simulations.push(request.data)
      return rpc.call(request)
    },
    async sendRawTransaction({ serializedTransaction: raw }) {
      const hash = keccak256(raw)
      const row = rows().find((r) => r.hash === hash)
      attempts.push({ raw, hash, reserved: row?.pending === 1 && row.serialized === raw })
      if (fault === 'before') {
        reserved.resolve()
        await release.promise
        throw Error('Simulated connection loss before acceptance.')
      }
      const actual = await rpc.sendRawTransaction({ serializedTransaction: raw })
      if (fault === 'after') throw Error('Simulated lost response after acceptance.')
      return actual
    },
  }
  const relay = (options = {}) =>
    createRelay({
      db,
      client,
      account,
      manifest,
      perTransaction: cost,
      perDay: cost,
      now: () => clock,
      ...options,
    })
  const checkSigned = async (i, body, nonce) => {
    const { raw, hash, reserved } = attempts[i]
    assert.equal(reserved, true)
    assert.equal(keccak256(raw), hash)
    assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), signer)
    const tx = parseTransaction(raw)
    assert.equal(tx.chainId, chainId)
    assert.equal(tx.type, 'legacy')
    assert.equal(tx.nonce, nonce)
    assert.equal(tx.value ?? 0n, 0n)
    assert.equal(tx.gas, padded(fixtureGas))
    assert.equal(tx.gasPrice, padded(fixturePrice))
    assert.equal(getAddress(tx.to), vault)
    assert.equal(tx.data, body.data)
  }
  try {
    assert.throws(() => relay({ account: operator }), /configuration/)
    assert.throws(() => relay({ perDay: cost - 1n }), /configuration/)
    let service = relay()
    assert(service.ready())
    const disabled = relay({ account: undefined })
    assert(!disabled.ready())
    await assert.rejects(disabled.request('relay', first), status(503))
    const bad = [
      null,
      {},
      { ...first, extra: 0 },
      { ...first, vault: target },
      { vault, data: '0x' },
      { vault, data: '0x0102' },
      { vault, data: first.data + '00' },
      { vault, data: first.data.slice(0, -2) },
      { vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'root' }) },
      deposit.body,
      send(undefined, operator.address),
      send(undefined, signer, 56),
      payload(sendSignals, '0x', ciphertext('33')).body,
      payload(sendSignals, '0x' + '22'.repeat(135), ciphertext('33')).body,
      send([root, 101n, 2n, 3n, 0n, 0n, 0n, 0n, 101n]),
      send([root, FIELD, 2n, 3n, 0n, 0n, 0n, 0n, 0n]),
      payload([root, 101n, 0n, 0n, 1n << 128n, BigInt(target), 0n, 0n, 0n]).body,
      payload([root, 101n, 0n, 0n, 1n, 0n, 0n, 0n, 0n]).body,
    ]
    for (const invalid of bad) await assert.rejects(service.request('relay', invalid), status(400))
    assert.equal(simulations.length, 0)
    assert.deepEqual(await service.request('receipt', first), { hash: null })
    await assert.rejects(relay({ perTransaction: cost - 1n }).request('relay', first), status(503))
    await assert.rejects(
      relay({ client: { ...client, getBalance: async () => cost - 1n } }).request('relay', first),
      status(503),
    )
    await assert.rejects(
      relay({
        client: { ...client, getTransactionCount: async (opts) => (opts.blockTag === 'pending' ? 1 : 0) },
      }).request('relay', first),
      status(503),
    )
    await assert.rejects(
      relay({ manifest: { ...manifest, vaults: [{ ...v, runtimeHash: zeroHash }] } }).request('relay', first),
      /deployment/,
    )
    assert.equal(signed.length + attempts.length + rows().length, 0)
    // Repeated calls in the same worker before the commit are throttled.
    // After the commit all observers can already recover the one reserved hash.
    const request = service.request('relay', first)
    await assert.rejects(service.request('relay', first), status(429))
    await Promise.race([reserved.promise, request.then(() => assert.fail('Expected a paused first send.'))])
    const hash = signed[0].hash
    assert.equal(signed.length, 1)
    assert.deepEqual(await service.request('relay', first), { hash })
    assert.deepEqual(await service.request('receipt', first), { hash })
    await assert.rejects(service.request('relay', distinct), status(429))
    await service.tick()
    assert.equal(attempts.length, 1)
    release.resolve()
    assert.deepEqual(await request, { hash })
    await checkSigned(0, first, 0)
    assert.equal(rows()[0].cost, String(cost))
    assert.equal(await rpc.getTransactionCount({ address: signer }), 0)
    close(db)
    db = open()
    service = relay()
    assert(!service.ready())
    assert.deepEqual(await relay({ account: undefined }).request('receipt', first), { hash })
    assert.deepEqual(await service.request('relay', first), { hash })
    await assert.rejects(service.request('relay', distinct), status(503))
    // A journaled nonce blocks the next spend even when gas remains.
    const spareBudget = relay({ perDay: 2n * cost })
    await assert.rejects(spareBudget.request('relay', distinct), status(503))
    assert.equal(spareBudget.ready(), false)
    assert.equal(spareBudget.waiting(), true)
    clock = started + 24999
    await service.tick()
    assert.equal(attempts.length, 1)
    // Replay exactly the journaled bytes. Lose the second acknowledgement
    // after the local chain mines it, then restart before reconciliation.
    fault = 'after'
    clock++
    await service.tick(false)
    assert.equal(attempts.length, 1)
    await Promise.all([service.tick(), service.tick(), service.request('relay', first)])
    assert.equal(attempts.length, 2)
    assert.equal(signed.length, 1)
    assert(attempts[1].raw === attempts[0].raw)
    await checkSigned(1, first, 0)
    const receipt = await mine(hash)
    assert.equal(getAddress(receipt.from), signer)
    assert.equal(rows()[0].pending, 1)
    close(db)
    db = open()
    service = relay()
    const conflict = relay({
      client: { ...client, getTransactionReceipt: async () => ({ ...receipt, blockHash: zeroHash }) },
    })
    await assert.rejects(conflict.tick(), status(503))
    assert.equal(rows()[0].pending, 1)
    await service.tick()
    assert.equal(rows()[0].pending, 0)
    assert.equal(rows()[0].serialized, null)
    assert.deepEqual(await service.request('relay', first), { hash })
    assert.equal(attempts.length, 2)
    assert.equal(await read('spent', 101n), true)
    assert.equal(await read('nextIndex'), 3)
    assert.equal(await read('reserve'), amount)
    const exit = payload([await read('root'), 102n, 0n, 0n, amount, BigInt(target), 0n, 0n, 103n])
    clock = started + day - 1
    await assert.rejects(service.request('relay', exit.body), status(503))
    clock++
    assert(service.ready())
    // A well-shaped altered withdrawal passes syntax but fails the actual
    // contract simulation before signing. The test verifier binds all signals.
    const changed = structuredClone(exit.args)
    changed[3][4] = amount - 1n
    const altered = encode(changed)
    await assert.rejects(service.request('relay', { vault, data: altered }))
    assert.equal(simulations.at(-1), altered)
    await assert.rejects(service.request('relay', distinct))
    assert.equal(simulations.at(-1), distinct.data)
    assert.equal(signed.length, 1)
    assert.equal(rows().length, 1)
    // Two worker instances share a SQLite journal and race for the same
    // spend. Only one reservation can be submitted on the local chain.
    fault = 'none'
    const secondDb = open()
    const peer = relay({ db: secondDb })
    const race = await Promise.allSettled([
      service.request('relay', exit.body),
      peer.request('relay', exit.body),
    ])
    const accepted = race.filter((r) => r.status === 'fulfilled')
    assert(accepted.length >= 1)
    const payout = accepted[0].value.hash
    assert(accepted.every((r) => r.value.hash === payout))
    await mine(payout)
    await service.tick()
    assert.deepEqual(await peer.request('relay', exit.body), { hash: payout })
    assert.equal(attempts.length, 3)
    await checkSigned(2, exit.body, 1)
    assert.equal(rows().length, 2)
    assert(rows().every((row) => row.pending === 0 && row.serialized === null && row.cost === String(cost)))
    assert.equal(new Set(attempts.map((a) => a.hash)).size, 2)
    assert.equal(await rpc.getTransactionCount({ address: signer }), 2)
    assert.equal(await rpc.getBalance({ address: target }), amount)
    assert.equal(await read('nullifierCount'), 3)
    assert.equal(await read('reserve'), 0n)
    assert(!service.ready())
    console.log(
      'Passed relay validation, signature binding, budget rollover, lost acknowledgements, restart recovery, receipt canonicality and concurrent submissions. Two unique local transactions mined.',
    )
  } finally {
    release.resolve()
    for (const connection of connections) connection.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

await withAnvil(run, { archive: true })
