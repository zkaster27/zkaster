import { COINS } from '../src/markets/market.ts'
export function publicMarket(url) {
  const symbol = url.searchParams.get('symbol') ?? 'BNBUSDT'
  const rows = COINS.map((c) => ({
    symbol: c + 'USDT',
    baseAsset: c,
    marginAsset: 'USDT',
    contractType: 'PERPETUAL',
    status: 'TRADING',
    markPrice: '450',
    time: Date.now(),
    priceChangePercent: '1.2',
    quoteVolume: '10000',
    lastFundingRate: '0.0001',
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' },
      { filterType: 'LOT_SIZE', minQty: '0.01', maxQty: '1000', stepSize: '0.01' },
      { filterType: 'MIN_NOTIONAL', notional: '5' },
    ],
  }))
  switch (url.pathname.split('/v3/')[1]) {
    case 'premiumIndex':
    case 'ticker/24hr':
      return rows
    case 'exchangeInfo':
      return { symbols: rows }
    case 'openInterest':
      return { symbol, openInterest: '2000' }
    case 'depth':
      return { T: Date.now(), bids: [['449', '10']], asks: [['451', '5']] }
    case 'klines':
      return Array.from({ length: 96 }, (_, i) => [
        Date.now() - (95 - i) * 900000,
        '449',
        '451',
        '448',
        '450',
        '1',
      ])
  }
}
