// Only public reads and an eth_call. No transaction is signed or broadcast.
import assert from 'node:assert/strict'
import { createPublicClient, http, getAddress } from 'viem'
import { bscMainnet } from '../src/bsc.ts'
import { depositCall, treasury } from '../src/live/deposit-call.ts'
const client = createPublicClient({ transport: http(bscMainnet.rpc) })
const endpoint =
  'https://www.asterdex.com/bapi/futures/v1/public/future/aster/deposit/assets?chainIds=56&networks=EVM&accountType=perp'
const [chain, code, assets] = await Promise.all([
  client.getChainId(),
  client.getCode({ address: treasury }),
  fetch(endpoint, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()),
])
assert.equal(chain, 56)
assert.ok(code && code !== '0x')
const bnb = assets.data.find((a) => a.name === 'BNB' && a.chainId === 56 && a.isNative)
assert.equal(bnb.decimals, 18)
const account = getAddress('0x1111111111111111111111111111111111111111')
const call = depositCall(account, '0.0001')
assert.ok(call.data.includes(bnb.contractAddress.toLowerCase().slice(2)))
await client.call({ account, ...call, stateOverride: [{ address: account, balance: 10n ** 18n }] })
console.log(
  'Aster lists native BNB for futures. BSC deposit call simulated with a disposable balance override.',
)
