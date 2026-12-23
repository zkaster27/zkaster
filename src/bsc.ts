// BSC's public dataseed handles wallet and receipt reads but disables eth_getLogs.
// Route only event queries through the separate log endpoint.
export const bscMainnet = {
  id: 56,
  name: 'BNB Smart Chain',
  nativeCurrency: { symbol: 'BNB', name: 'BNB', decimals: 18 },
  rpc: 'https://bsc-dataseed.bnbchain.org',
  logsRpc: 'https://public-bsc.nownodes.io',
  explorer: 'https://bscscan.com',
} as const
