# @solramp/sdk

Self-owned, zero-fee Solana **Mainnet-Beta** onramp package built directly on `@solana/web3.js` and `@solana/pay`.
Zero third-party onramp packages, zero sales reps, and zero external commercial onramp APIs.

## Package Exports
- `@solramp/sdk`: Browser & isomorphic client (`SolRampClient`, `FreeP2POnrampEngine`, `createSolanaPayUrl`, `validateSolanaAddress`, `generateSolanaTreasuryKeypair`).
- `@solramp/sdk/server`: Node.js Solana Mainnet settlement & security engine (`MainnetOnrampEngine`, `fetchSpotSolPrice`, `generateGooglePayEcV2Keypair`, `verifyAndDecryptGooglePayEcV2Token`, `signWebhookPayload`, `verifyWebhookSignature`).

## Features
- **Solana Mainnet-Beta Default**: Defaults to `mainnet-beta` (override with `SOLANA_NETWORK=devnet` for testing).
- **0.00% Platform Fees**: $0.00 processing fee and $0.00 FX spread using public SOL spot tickers (CoinGecko, Kraken, Binance).
- **Google Pay PRODUCTION API (No Test / No Simulation)**: Generates NIST P-256 ECv2 keys and performs real ECDH + HKDF-SHA256 + HMAC-SHA256 + AES-256-CTR payload verification on your server.
- **Self-Hosted P2P & POS**: Includes `FreeP2POnrampEngine` for peer-to-peer fiat rails and `@solana/pay` QR terminal support.

## Quick Start (Client + Server)

```ts
import { SolRampClient } from '@solramp/sdk';
import { MainnetOnrampEngine } from '@solramp/sdk/server';

const solramp = new SolRampClient({
  apiBaseUrl: 'https://your-onramp-domain.com',
  cluster: 'mainnet-beta',
});

const engine = new MainnetOnrampEngine({
  cluster: 'mainnet-beta',
  rpcUrl: process.env.SOLANA_RPC_URL,
});

const quote = await engine.computeZeroFeeQuote({
  fiatAmount: 100,
  fiatCurrency: 'USD',
});
```
