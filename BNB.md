# BNB integration and release guide

## Funding and trading

Blindside uses [Aster Futures API v3](https://github.com/asterdex/api-docs/blob/master/V3%28Recommended%29/EN/aster-finance-futures-api-v3.md). No server-side trading key is required.

- **Deposits** use [depositFor](https://github.com/asterdex/api-docs/blob/master/demo/aster-deposit-withdrawal.md#depositfor) with native BNB and broker 0. Review both addresses, the amount and the contract before approving. The browser stores deposit hashes and public details locally. Confirm the BNB credit and available USDT margin on Aster separately from the BSC receipt. The app does not convert currencies.
- **Trading** uses a 24-hour perps-only API wallet. The backup-based account encrypts its key locally. The external wallet view holds it in memory. Forgetting a key removes local access only. Manage venue approvals on Aster. The order ticket supports one-way mode, GTC limit orders, protected IOC orders, reduce-only orders, cancellations and leverage changes.
- **Withdrawals** use a separate IP-bound key held in memory for up to 24 hours. Blindside reads the public IPv4 address through ipify. Each [withdrawal](https://github.com/asterdex/api-docs/blob/master/demo/aster-deposit-withdrawal.md#evm-withdraw-signature) needs an owner signature. Review the destination and fee, then check activity before retrying an unconfirmed submission.

## BSC checks

```sh
npm run vault:build
npm run check:bsc
npm run check:funding
```

The two network checks make public reads and simulations. They do not broadcast transactions. [BSC network settings](src/bsc.ts) separate event queries from ordinary wallet reads. For historical fee audits, set `BSC_ARCHIVE_RPC_URL` to an HTTPS endpoint with historical state and logs.

## Private transfers

The app reads [the release manifest](src/privacy/config.json) at build time. The repository includes the public contribution input for `/contribute` and local simulator fixtures. A production BSC vault requires its own verified deployment evidence and matching proof files.

1. Run `npm run test:bsc-account` after building and before binding a vault. The optional `npm run test:account` and `npm run test:browser-privacy` suites use a disposable local chain and require a local ceremony directory at `output/ceremony/rehearsal`.
2. For a BSC rehearsal, stage the reviewed ceremony's `vault.wasm`, `vault.zkey` and `verification-key.json` in `public/privacy-assets/`. Run `node scripts/rehearse-bsc.mjs "$CEREMONY_DIR"` to verify the files and rehearse deployment on local Anvil with chain ID 56.
3. Review the verifier, collector, vault bytecode, fee settings, operator roles and relay budget. Use `scripts/draft-vault.mjs` and `npm run vault:prepare` to prepare unsigned deployment transactions.
4. After approved BSC deployments finalize, verify their evidence and install the manifest and proof files.

```sh
npm run vault:bind -- check "$CEREMONY_DIR" "$EVIDENCE_JSON" "$REVIEWER"
npm run vault:bind -- install "$CEREMONY_DIR" "$EVIDENCE_JSON" "$REVIEWER"
npm run build
```

Keep the relay disabled or in standby until the manifest is bound. Configure a dedicated BSC relay address, signer, per-transaction gas budget and daily gas budget in wei.

## Hosted checks

Pass the HTTPS origin of the BNB deployment without a trailing slash to `npm run check:hosted -- "$ORIGIN"`. Set `BSC_APP_ORIGIN` for browser checks in hosted mode. To check a local production build, run `npm run check:pages -- --local`.
