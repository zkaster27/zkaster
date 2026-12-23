# Blindside on BNB Smart Chain

Blindside is a browser wallet for native BNB on chain 56 with perpetuals trading through Aster. The default market is BNB-USDT.

**Private transfers are disabled in this checkout.** The [BSC release manifest](src/privacy/config.json) has no verified vaults. BNB deposits to Aster are public and link the sending wallet to the trading address.

## Run locally

Use Node.js 24 or newer.

```sh
npm ci
npm run dev
```

Open [the app](http://127.0.0.1:5173/app) to create or restore an account. Use [the external wallet view](http://127.0.0.1:5173/app?external) to connect a browser wallet. The development server uses live market and chain endpoints. For an isolated wallet demo, start `npm run dev:simulator` and open [the simulator](http://127.0.0.1:5173/).

| Route | Action |
| --- | --- |
| `/fund-perps` | Fund the trading address derived from the account backup. |
| `/funding` | Review a BNB deposit from a connected wallet. |
| `/perps` | View markets, manage trading access and review orders. |
| `/funding?direction=return` | Review an Aster withdrawal to BNB Smart Chain. |
| `/activity` | Check account activity and transfer status. |

Check the trading address after restoring a backup and before depositing. The address depends on the BSC and Aster settings in [account identity](src/account/identity.ts).

## Verify the project

The browser checks need Chrome or Playwright Chromium. Contract and release checks use Foundry with Solidity 0.8.28.

```sh
npm ci --prefix circuits
npm run check
npm run test:contracts
npm run test:vault-release
```

The trading browser tests intercept signed requests locally. A passing test does not establish that a live order filled or that Aster credited a deposit.

See the [BNB integration and release guide](BNB.md) for funding, withdrawals, proof files and hosted checks.
