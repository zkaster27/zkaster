// Standalone integration test. No external RPC, wallet or persistent chain state.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { groth16 } from 'snarkjs'
import { ContractFunctionRevertedError, parseEventLogs } from 'viem'
import { withAnvil, disposable, operator, relayer, env } from './with-anvil.mjs'
import { withProver } from './with-prover.mjs'

async function makeProof({ createNote, proveSpend, verifyReceipt }) {
  const note = createNote('BNB', 3n * 10n ** 18n)
  const { receipt } = await proveSpend(note, 125n * 10n ** 16n, disposable().address)
  assert(await verifyReceipt(receipt))
  const signals = [receipt.root, receipt.nullifier, receipt.changeCommitment, receipt.paymentCommitment]
  const calldata = await groth16.exportSolidityCallData(receipt.proof, signals)
  const args = JSON.parse('[' + calldata + ']', (_, v) => (typeof v === 'string' ? BigInt(v) : v))
  assert.deepEqual(args[3], signals.map(BigInt))
  return args
}

async function testSettlement() {
  execFileSync('forge', ['build', 'src/LocalSpendRegistry.sol', '--offline', '--quiet'], {
    cwd: 'contracts',
    env,
  })
  const artifact = JSON.parse(
    readFileSync('contracts/out/LocalSpendRegistry.sol/LocalSpendRegistry.json', 'utf8'),
  )
  const { abi } = artifact
  const args = await withProver(makeProof)
  const [root, nullifier, changeCommitment, paymentCommitment] = args[3]

  await withAnvil(async (client) => {
    const mined = async (tx, status = 'success') => {
      const result = await client.waitForTransactionReceipt({ hash: await tx, timeout: 10_000 })
      assert.equal(result.status, status)
      return result
    }
    const deployed = await mined(
      client.deployContract({ account: operator, abi, bytecode: artifact.bytecode.object }),
    )
    const contract = { address: deployed.contractAddress, abi }
    const verifier = await client.readContract({ ...contract, functionName: 'verifier' })
    assert(await client.getCode({ address: verifier }))

    await mined(
      client.writeContract({ ...contract, account: operator, functionName: 'registerRoot', args: [root] }),
    )
    const spend = { ...contract, account: relayer, functionName: 'settle', args }
    const result = await mined(client.writeContract(spend))
    const events = parseEventLogs({ abi, logs: result.logs, eventName: 'SpendRecorded' })
    assert.equal(events.length, 1)
    assert.equal(events[0].address.toLowerCase(), contract.address.toLowerCase())
    assert.deepEqual(events[0].args, { root, nullifier, changeCommitment, paymentCommitment })
    assert(await client.readContract({ ...contract, functionName: 'isSettled', args: [args[3]] }))
    assert(await client.readContract({ ...contract, functionName: 'spent', args: [nullifier] }))

    await assert.rejects(
      client.simulateContract(spend),
      (error) =>
        error.walk?.((cause) => cause instanceof ContractFunctionRevertedError)?.data?.errorName ===
        'AlreadySpent',
    )
    // Bypass gas estimation only for this deliberate replay on the disposable chain.
    const replay = await mined(client.writeContract({ ...spend, gas: 500_000n }), 'reverted')
    assert.equal(replay.logs.length, 0)
  })
}

try {
  await testSettlement()
  console.log('Fresh proof settled, SpendRecorded matched, replay reverted. Local Anvil stopped.')
  process.exit(0)
} catch (error) {
  console.error(error.shortMessage ?? error.message)
  process.exit(1)
}
