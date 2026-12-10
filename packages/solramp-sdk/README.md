# @solramp/sdk

Self-hosted, zero-fee Solana onramp SDK and REST API client built directly on `@solana/web3.js`.
No Coinbase, Stripe, MoonPay, or third-party onramp dependencies.

## Features
- **0.00% Platform Fees**: $0.00 processing fee and $0.00 FX spread; treasury sponsors Solana network fees.
- **Multiple Payment Rails**: Bank Transfer (ACH/FedNow), SEPA Instant, Direct Debit Card Rail, Apple/Google Pay Direct, Wire Transfer, and P2P Instant.
- **Direct Solana Settlement**: Validates Base58 recipient addresses and queries balances/signatures via `@solana/web3.js`. Backend signs and broadcasts real `SystemProgram.transfer` transactions to Solana Devnet or Mainnet-Beta.

## Quick Start

```ts
import { SolRampClient } from '@solramp/sdk';

const solramp = new SolRampClient({
  apiBaseUrl: 'https://your-onramp-domain.com',
  cluster: 'mainnet-beta',
});

// 1. Get a zero-fee quote
const quote = await solramp.getQuote({
  fiatAmount: 100,
  fiatCurrency: 'USD',
});

// 2. Inspect & verify destination Solana wallet on-chain
const wallet = await solramp.inspectWallet('YourSolanaPublicKey...');

// 3. Create an onramp purchase order
const order = await solramp.createOrder({
  destinationWallet: wallet.address,
  fiatAmount: 100,
  fiatCurrency: 'USD',
  paymentRail: 'bank_ach',
});
```
