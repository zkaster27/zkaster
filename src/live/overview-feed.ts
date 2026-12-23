import { tickers, trends, type overviewReader, type PublicSnapshot } from '../markets/overview'
import { contexts, trendStream } from '../markets/stream'
import { useLiveRead, type LiveRead } from './use-live-read'

function overview<T>(
  source: ReturnType<typeof overviewReader<T>>,
  watch: (current: () => PublicSnapshot<T> | undefined, emit: (data: T, at: number) => void) => () => void,
): LiveRead<T> {
  const expire = (snapshot: PublicSnapshot<T>) => ({
    ...snapshot,
    expires: snapshot.at + 2 * source.interval,
  })
  return {
    interval: source.interval,
    recent() {
      const saved = source.recent()
      return saved && expire(saved)
    },
    load: async (signal) => expire(await source.load(signal)),
    watch: (current, publish) => watch(current, (data, at) => publish(expire(source.remember({ data, at })))),
  }
}
const prices = overview(tickers, (_, emit) => contexts(emit))
const daily = overview(trends, trendStream)
export const usePrices = (enabled = true) => useLiveRead(prices, enabled)
export const useTrends = () => useLiveRead(daily).data
export function percent(value: number) {
  return (
    value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: 'exceptZero',
    }) + '%'
  )
}
