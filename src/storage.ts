import { openDB, type DBSchema } from 'idb'
import { newVault, type Vault } from './ledger'

type Packet = { revision: string; key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
interface Data extends DBSchema {
  vault: { key: string; value: Packet }
}

function database() {
  return openDB<Data>('stealth-bsc-local-v1', 1, {
    upgrade(db) {
      db.createObjectStore('vault')
    },
  })
}

// Browser-origin storage for fictitious funds. Local scripts can use this key.
// Never import a real signing key into this demo.
export async function seal(v: Vault, key?: CryptoKey): Promise<Packet> {
  const k =
    key ?? (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(v.revision) },
    k,
    new TextEncoder().encode(JSON.stringify(v)),
  )
  return { key: k, revision: v.revision, iv, ciphertext }
}

export async function unseal(data: Packet): Promise<Vault> {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.iv, additionalData: new TextEncoder().encode(data.revision) },
    data.key,
    data.ciphertext,
  )
  return JSON.parse(new TextDecoder().decode(plain))
}

export async function loadVault(): Promise<Vault> {
  const db = await database()
  try {
    const saved = await db.get('vault', 'local')
    if (saved) return await unseal(saved)
    const initial = newVault()
    const data = await seal(initial)
    const tx = db.transaction('vault', 'readwrite')
    const other = await tx.store.get('local')
    if (!other) await tx.store.add(data, 'local')
    await tx.done
    return other ? await unseal(other) : initial
  } finally {
    db.close()
  }
}

export async function commitVault(current: Vault, next: Vault, reset = false) {
  const db = await database()
  const conflict = new Error('Your demo changed in another tab. Reload to view the latest balance.')
  try {
    const prev = await db.get('vault', 'local')
    if (!prev || prev.revision !== current.revision) throw conflict
    next.revision = crypto.randomUUID()
    const data = await seal(next, reset ? undefined : prev.key)
    const tx = db.transaction('vault', 'readwrite')
    if ((await tx.store.get('local'))?.revision !== current.revision) throw conflict
    await tx.store.put(data, 'local')
    await tx.done
  } finally {
    db.close()
  }
}
