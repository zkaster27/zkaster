import { useState, memo, type ReactNode } from 'react'
import type { Market } from './markets/market'

export const price = (value: number) =>
  value.toLocaleString('en-US', { maximumFractionDigits: value < 100 ? 3 : 2, minimumFractionDigits: 2 })
export const Chart = memo(
  function Chart({
    market,
    compact = false,
  }: {
    market: Pick<Market, 'coin' | 'mark' | 'interval' | 'candles' | 'status'>
    compact?: boolean
  }) {
    const bars = market.candles.slice(compact ? -54 : -96)
    const lo = Math.min(...bars.map((c) => c.low), market.mark)
    const hi = Math.max(...bars.map((c) => c.high), market.mark)
    const pad = (hi - lo) * 0.08 || 0.01
    const y = (v: number) => (100 * (hi + pad - v)) / (hi - lo + 2 * pad)
    const vMax = Math.max(...bars.map((c) => c.volume), 1)
    const time = (t: number) =>
      market.interval === '1d' || market.interval === '4h' || (market.interval === '1h' && !compact)
        ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    const color = market.mark >= bars.at(-1)!.open ? 'var(--green)' : 'var(--red)'
    const count = compact ? 4 : 6
    return (
      <div
        className={'chart ' + (compact ? 'compact' : '')}
        role="img"
        aria-label={market.coin + ' ' + market.interval + ' candles · ' + market.status + ' prices'}
      >
        <Plot key={market.coin + market.interval} bars={bars} time={time}>
          {Array.from({ length: count }, (_, i) => {
            const value = hi + ((lo - hi) * i) / (count - 1)
            return (
              <div className="grid-line" key={i} style={{ top: y(value) + '%' }}>
                {Math.abs(y(value) - y(market.mark)) > (compact ? 12 : 7) && <span>{price(value)}</span>}
              </div>
            )
          })}
          <svg viewBox={'0 0 ' + bars.length * 10 + ' 100'} preserveAspectRatio="none" aria-hidden="true">
            {bars.map((c, i) => {
              const up = c.close >= c.open
              const tint = up ? 'var(--green)' : 'var(--red)'
              return (
                <g key={i} fill={tint}>
                  {!compact && (
                    <rect
                      x={i * 10 + 1.5}
                      y={100 - (c.volume / vMax) * 16}
                      height={(c.volume / vMax) * 16}
                      width="7"
                      opacity=".16"
                    />
                  )}
                  <line
                    x1={i * 10 + 5}
                    x2={i * 10 + 5}
                    y1={y(c.high)}
                    y2={y(c.low)}
                    stroke={tint}
                    vectorEffect="non-scaling-stroke"
                  />
                  <rect
                    x={i * 10 + 1.45}
                    y={y(Math.max(c.open, c.close))}
                    height={Math.max(compact ? 1 : 0.55, Math.abs(y(c.open) - y(c.close)))}
                    width="7.1"
                    rx=".32"
                  />
                </g>
              )
            })}
          </svg>
          <div className="grid-line mark" style={{ top: y(market.mark) + '%', color }}>
            <span style={{ background: color }}>{price(market.mark)}</span>
          </div>
        </Plot>
        <div className="times">
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <span key={f}>{time(bars[Math.floor((bars.length - 1) * f)].time)}</span>
          ))}
        </div>
      </div>
    )
  },
  (a, b) =>
    a.compact === b.compact &&
    a.market.candles === b.market.candles &&
    a.market.mark === b.market.mark &&
    a.market.coin === b.market.coin &&
    a.market.interval === b.market.interval &&
    a.market.status === b.market.status,
)

// Pointer movement only updates the crosshair. React can reuse the entire SVG.
function Plot({
  bars,
  time,
  children,
}: {
  bars: Market['candles']
  time: (value: number) => string
  children: ReactNode
}) {
  const [hover, setHover] = useState<number | null>(null)
  const at = hover != null ? bars[hover] : undefined
  return (
    <div
      className="plot"
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        const { left, width } = e.currentTarget.getBoundingClientRect()
        setHover(
          Math.min(bars.length - 1, Math.max(0, Math.floor((bars.length * (e.clientX - left)) / width))),
        )
      }}
    >
      {children}
      {at && hover != null && (
        <>
          <div className="hair" style={{ left: ((hover + 0.5) * 100) / bars.length + '%' }} />
          <div className="ohlc" style={hover < bars.length / 2 ? { right: 0 } : { left: 0 }}>
            {time(at.time)} · {price(at.open)} → {price(at.close)}
            <br />H {price(at.high)} · L {price(at.low)}
          </div>
        </>
      )}
    </div>
  )
}
