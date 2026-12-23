import type { Account } from './identity'
import type { VaultInfo } from '../privacy/release'
import { accountKeys } from '../privacy/keys'
import { scan } from '../privacy/scan'

type Summary = { value: bigint; at: number }
// A dashboard reader belongs to one unlock and one pinned deployment. Neither
// the spend path nor WalletView uses its keys or its last displayed total.
function createReader(a: Account, v: VaultInfo) {
  const keys = accountKeys(a.seed, v)
  let last: Summary | undefined
  let pending: Promise<Summary> | undefined
  a.signal.addEventListener(
    'abort',
    () => {
      last = undefined
      keys.view.fill(0)
      keys.secret = 0n
      sessions.delete(a)
    },
    { once: true },
  )
  return {
    keys,
    recent() {
      if (!last || a.signal.aborted) return
      const age = Date.now() - last.at
      if (age >= 0 && age < 60000) return last
    },
    refresh() {
      a.signal.throwIfAborted()
      if (pending) return pending
      const at = Date.now()
      pending = scan(v, keys, undefined, a.signal)
        .then(({ total }) => {
          a.signal.throwIfAborted()
          last = { value: total, at }
          return last
        })
        .catch((error) => {
          last = undefined
          throw error
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    },
  }
}
const sessions = new WeakMap<Account, WeakMap<VaultInfo, ReturnType<typeof createReader>>>()
export function overviewBalance(a: Account, v: VaultInfo) {
  a.signal.throwIfAborted()
  let vaults = sessions.get(a)
  if (!vaults) {
    vaults = new WeakMap()
    sessions.set(a, vaults)
  }
  let reader = vaults.get(v)
  if (!reader) {
    reader = createReader(a, v)
    vaults.set(v, reader)
  }
  return reader
}
