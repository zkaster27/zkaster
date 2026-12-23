import type { Account } from './identity'
import { accountKeys } from '../privacy/keys'
import { reader, type VaultInfo } from '../privacy/release'
import { scan } from '../privacy/scan'
import { buildPayment, vaultGas, type Ready } from '../privacy/transactions'

export type ShieldPlan = {
  ready: Ready
  reserve: bigint
  balance: bigint
  vault: VaultInfo['deploy']
  fromBlock: bigint
}

// The proof commits to the deposit amount. Size it with a simulation first,
// then simulate the exact proof the user will review. Neither step signs.
export async function prepareShield(a: Account, v: VaultInfo, signal: AbortSignal): Promise<ShieldPlan> {
  signal = AbortSignal.any([a.signal, signal])
  signal.throwIfAborted()
  if (v.asset.address) throw Error('Shielding requires the native BNB vault.')
  const keys = accountKeys(a.seed, v)
  try {
    const [snapshot, balance] = await Promise.all([
      scan(v, keys, undefined, signal),
      reader.getBalance({ address: a.owner, blockTag: 'pending' }),
    ])
    if (balance <= 1n) throw Error('Insufficient BNB to cover network gas.')
    // Start at the smallest deposit so the account can cover the simulation.
    let amount = 1n
    for (let i = 0; i < 3; i++) {
      signal.throwIfAborted()
      const ready = await buildPayment(v, snapshot, keys, 'Shield', amount, a.owner, a.owner, signal)
      signal.throwIfAborted()
      const { cost } = await vaultGas(a.owner, v.address, ready.value, ready.data)
      signal.throwIfAborted()
      if (cost >= balance) throw Error('Insufficient BNB to cover network gas.')
      const reserve = balance - amount
      if (i > 0 && cost <= reserve)
        return { ready, reserve, balance, vault: v.deploy, fromBlock: snapshot.block }
      // Allow 12.5% for price movement on top of the vault's gas limit buffer.
      // Unspent gas remains in the trading wallet.
      const budget = cost + (cost + 7n) / 8n
      amount = balance - (budget < balance ? budget : cost)
    }
    throw Error('Gas changed while preparing the deposit. Check the amount again.')
  } finally {
    keys.view.fill(0)
    keys.secret = 0n
  }
}
