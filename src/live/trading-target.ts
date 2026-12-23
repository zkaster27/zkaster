import { useEffect, useState } from 'react'
import { getAddress, type Address } from 'viem'
import { COINS, type Coin } from '../markets/market'
import { validTradingAddress } from './account'

// Opt-in convenience for copying a public recipient between screens. Never
// authorization to spend or evidence of wallet control. No source address,
// signature, key, provider or account balances are stored alongside it.
const storageKey = 'blindside.aster.trading-target.v1'
const changed = 'stealth:trading-target'
const lifetime = 15 * 60 * 1000
export type TradingTarget = Readonly<{ address: Address; coin: Coin; expiresAt: number }>

export function getTradingTarget(): TradingTarget | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return
    const target = raw.length <= 200 ? JSON.parse(raw) : undefined
    const now = Date.now()
    if (
      !target ||
      Object.keys(target).sort().join(',') !== 'address,coin,expiresAt' ||
      typeof target.address !== 'string' ||
      !validTradingAddress(target.address) ||
      getAddress(target.address) !== target.address ||
      !COINS.includes(target.coin) ||
      !Number.isSafeInteger(target.expiresAt) ||
      target.expiresAt <= now ||
      target.expiresAt > now + lifetime
    ) {
      sessionStorage.removeItem(storageKey)
      return
    }
    return target
  } catch {
    return
  }
}

export function clearTradingTarget() {
  try {
    sessionStorage.removeItem(storageKey)
  } catch {
    /* Disabled browser storage. */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(changed))
}

export function saveTradingTarget(address: string, coin: Coin) {
  if (!validTradingAddress(address) || !COINS.includes(coin)) throw Error('Choose a valid trading account.')
  const target: TradingTarget = { address: getAddress(address), coin, expiresAt: Date.now() + lifetime }
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(target))
    if (getTradingTarget()?.address !== target.address) throw Error()
  } catch {
    throw Error('Tab storage is unavailable. Copy your trading address and paste it into Funding.')
  }
  window.dispatchEvent(new Event(changed))
  return target
}

export function useTradingTarget() {
  const [target, show] = useState<TradingTarget>()
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const latest = getTradingTarget()
      show(latest)
      if (latest) timer = setTimeout(refresh, Math.max(1, latest.expiresAt - Date.now()))
    }
    refresh()
    window.addEventListener(changed, refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener(changed, refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return target
}
