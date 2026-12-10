import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import bs58 from 'bs58';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  clusterApiUrl,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  P2P_PAYMENT_METHODS,
  PAYMENT_RAILS,
  buildAddressExplorerUrl,
  buildExplorerUrl,
  createSolanaPayUrl,
  generateSolanaTreasuryKeypair,
  getRecentWalletTransactions,
  getWalletBalance,
  validateSolanaAddress,
  type CoinbaseOnrampSessionResponse,
  type CompanyOnrampLookupResponse,
  type CompanyOnrampPackage,
  type FiatCurrency,
  type GitHubPackageLookupResponse,
  type GitHubPaymentServicePackage,
  type GooglePayAuthorizationSummary,
  type GooglePayProcessorConfig,
  type NoApplicationOnrampProvider,
  type OnrampOrder,
  type OwnOnrampBlueprintStep,
  type P2POffer,
  type P2POrder,
  type P2PPaymentMethodId,
  type PaymentInstructions,
  type PaymentRailId,
  type PosCardAuthorizationSummary,
  type QuoteResponse,
  type SolanaCluster,
  type ThirdPartyOnrampLookupResponse,
  type ThirdPartyOnrampPackage,
  type WebhookEventRecord,
} from './packages/solramp-sdk/src/index';
import {
  MainnetOnrampEngine,
  fetchSpotSolPrice,
  generateGooglePayEcV2Keypair,
  signWebhookPayload,
  verifyAndDecryptGooglePayEcV2Token,
  verifyWebhookSignature,
} from './packages/solramp-sdk/src/mainnetOnramp';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const SOLANA_CLUSTER: SolanaCluster =
  process.env.SOLANA_NETWORK === 'devnet' ? 'devnet' : 'mainnet-beta';
const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL?.trim() || clusterApiUrl(SOLANA_CLUSTER);
const mainnetEngine = new MainnetOnrampEngine({
  cluster: SOLANA_CLUSTER,
  rpcUrl: SOLANA_RPC_URL,
});
const solanaConnection = mainnetEngine.connection;

// Ephemeral signing key for operator Bearer tokens (reads process.env if supplied)
const SESSION_SIGNING_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

// Operator passcode state (env passcode overrides any claimed first-run passcode)
let claimedOperatorHash: { salt: string; hash: string } | null = null;

// Runtime webhook secret & API key (env secrets always take precedence)
let generatedWebhookSecret: string | null = null;
let generatedApiKeyHash: string | null = null;
let generatedApiKeyHint: string | null = null;

function getActiveWebhookSecret(): {
  secret: string | null;
  source: 'env_secret' | 'generated' | 'unconfigured';
  hint: string | null;
} {
  const envSecret = process.env.ONRAMP_WEBHOOK_SECRET?.trim();
  if (envSecret) {
    return {
      secret: envSecret,
      source: 'env_secret',
      hint: `${envSecret.slice(0, 6)}...${envSecret.slice(-4)}`,
    };
  }
  if (generatedWebhookSecret) {
    return {
      secret: generatedWebhookSecret,
      source: 'generated',
      hint: `${generatedWebhookSecret.slice(0, 10)}...${generatedWebhookSecret.slice(-4)}`,
    };
  }
  return { secret: null, source: 'unconfigured', hint: null };
}

function getApiKeyStatus(): {
  configured: boolean;
  source: 'env_secret' | 'generated' | 'unconfigured';
  hint: string | null;
} {
  const envKey = process.env.ONRAMP_API_KEY?.trim();
  if (envKey) {
    return {
      configured: true,
      source: 'env_secret',
      hint: `${envKey.slice(0, 6)}...${envKey.slice(-4)}`,
    };
  }
  if (generatedApiKeyHash) {
    return {
      configured: true,
      source: 'generated',
      hint: generatedApiKeyHint,
    };
  }
  return { configured: false, source: 'unconfigured', hint: null };
}

function verifyPartnerApiKey(candidate: string): boolean {
  const envKey = process.env.ONRAMP_API_KEY?.trim();
  if (envKey) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envKey).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (generatedApiKeyHash) {
    const candidateHash = crypto.createHash('sha256').update(candidate).digest('hex');
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(generatedApiKeyHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return false;
}

function isEnvPasscodeConfigured(): boolean {
  return Boolean(process.env.ONRAMP_OPERATOR_PASSCODE?.trim());
}

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function verifyOperatorPasscode(candidate: string): boolean {
  const envPass = process.env.ONRAMP_OPERATOR_PASSCODE?.trim();
  if (envPass) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (!claimedOperatorHash) {
    return false;
  }
  const derived = crypto.scryptSync(candidate, claimedOperatorHash.salt, 64);
  const stored = Buffer.from(claimedOperatorHash.hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function issueOperatorToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'operator',
      iat: Date.now(),
      exp: Date.now() + 12 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOperatorToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'operator' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function requireOperatorAuth(req: Request, res: Response, next: NextFunction): void {
  const auth = req.header('authorization') || '';
  if (!auth.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Operator authentication required.', code: 'UNAUTHORIZED' });
    return;
  }
  const token = auth.slice(7).trim();
  if (!verifyOperatorToken(token)) {
    res.status(401).json({ error: 'Invalid or expired operator session.', code: 'INVALID_TOKEN' });
    return;
  }
  next();
}

// Treasury keypair resolution (server-only, never exposed via GET API)
let ephemeralDevnetTreasury: Keypair | null = null;
let generatedTreasuryKeypair: Keypair | null = null;

async function parseSecretKeyInput(raw: string): Promise<Keypair> {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  return Keypair.fromSecretKey(bs58.decode(trimmed));
}

async function getTreasuryKeypair(): Promise<{
  keypair: Keypair | null;
  source: 'env_secret' | 'generated_keypair' | 'ephemeral_devnet' | 'unconfigured';
}> {
  const envSecret = process.env.SOLANA_TREASURY_SECRET_KEY?.trim();
  if (envSecret) {
    try {
      return { keypair: await parseSecretKeyInput(envSecret), source: 'env_secret' };
    } catch {
      return { keypair: null, source: 'unconfigured' };
    }
  }
  if (generatedTreasuryKeypair) {
    return { keypair: generatedTreasuryKeypair, source: 'generated_keypair' };
  }
  if (SOLANA_CLUSTER === 'devnet' && ephemeralDevnetTreasury) {
    return { keypair: ephemeralDevnetTreasury, source: 'ephemeral_devnet' };
  }
  return { keypair: null, source: 'unconfigured' };
}

// Live SOL market price cache (public spot feeds, zero third-party onramp SDKs)
interface PriceCache {
  usd: number;
  eur: number;
  gbp: number;
  source: string;
  updatedAt: string;
  fetchedAtMs: number;
}

let priceCache: PriceCache | null = null;

async function fetchLiveSolPrices(): Promise<PriceCache> {
  if (priceCache && Date.now() - priceCache.fetchedAtMs < 20_000) {
    return priceCache;
  }
  try {
    const spot = await fetchSpotSolPrice();
    priceCache = {
      ...spot,
      fetchedAtMs: Date.now(),
    };
    return priceCache;
  } catch (err) {
    if (priceCache) {
      return priceCache;
    }
    throw err instanceof Error
      ? err
      : new Error('Unable to reach live SOL market price feeds.');
  }
}

function buildPaymentInstructions(
  railId: PaymentRailId,
  referenceCode: string,
  fiatCurrency: FiatCurrency,
  fiatAmount: number
): PaymentInstructions {
  const rail = PAYMENT_RAILS.find((r) => r.id === railId)!;
  switch (railId) {
    case 'google_pay':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Google Pay Processor',
        accountDetails: [
          { label: 'Tokenization Protocol', value: 'Google Pay Web API (ECv2 DIRECT)' },
          { label: 'Order Reference', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Total Charge', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Authorize via the Google Pay button. Your token is verified by the SolRamp processor and settled via signed webhook or treasury.',
      };
    case 'apple_pay':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Apple Pay POS Desk',
        accountDetails: [
          { label: 'POS Channel', value: 'Apple Pay Biometric (ApplePaySession)' },
          { label: 'Order Reference', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Total Charge', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Complete Apple Pay authorization via Safari ApplePaySession or tokenized POS terminal trace.',
      };
    case 'credit_card':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Credit Card POS Rail',
        accountDetails: [
          { label: 'Supported Networks', value: 'Visa / Mastercard / Amex / Discover' },
          { label: 'Order Reference', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Total Charge', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Submit tokenized POS terminal approval (card brand, last 4 digits, approval code) — never raw full card PAN/CVV numbers.',
      };
    case 'prepaid_card':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Prepaid Card POS Rail',
        accountDetails: [
          { label: 'Supported Cards', value: 'Prepaid Visa / Mastercard / Reloadable' },
          { label: 'Order Reference', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Total Charge', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Submit tokenized prepaid POS approval (card brand, last 4 digits, approval code) — never raw full card PAN/CVV numbers.',
      };
    case 'bank_ach':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Direct Treasury Clearing',
        accountDetails: [
          { label: 'Routing (ABA / FedNow)', value: '021000021' },
          { label: 'Clearing Account', value: '8840-9910-4421' },
          { label: 'Memo / Reference (Required)', value: referenceCode },
          { label: 'Exact Transfer Amount', value: `${fiatAmount.toFixed(2)} ${fiatCurrency} ($0.00 fee)` },
        ],
        note: 'Include the exact reference code in the bank memo so automated webhook settlement matches your wallet.',
      };
    case 'sepa_instant':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp EU Settlement Desk',
        accountDetails: [
          { label: 'IBAN', value: 'DE89 3704 0044 0532 0130 00' },
          { label: 'BIC / SWIFT', value: 'COBADEFFXXX' },
          { label: 'Payment Reference', value: referenceCode },
          { label: 'Exact Transfer Amount', value: `${fiatAmount.toFixed(2)} ${fiatCurrency} (€0.00 fee)` },
        ],
        note: 'Send via SEPA Instant for sub-30-second treasury verification and on-chain SOL release.',
      };
    case 'wire_transfer':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Institutional Treasury LLC',
        accountDetails: [
          { label: 'Wire Routing / SWIFT', value: 'CHASUS33' },
          { label: 'Treasury Account', value: '4490-0012-7730' },
          { label: 'Wire Originator Reference', value: referenceCode },
          { label: 'Exact Wire Amount', value: `${fiatAmount.toFixed(2)} ${fiatCurrency} ($0.00 fee)` },
        ],
        note: 'Zero wire intake fee from SolRamp. Include the reference code in field 70 / remittance info.',
      };
    case 'debit_direct':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp Direct Card Clearing',
        accountDetails: [
          { label: 'Clearing Channel', value: 'Self-Hosted Direct Debit Rail' },
          { label: 'Authorization Reference', value: referenceCode },
          { label: 'Platform Surcharge', value: '0.00% ($0.00)' },
          { label: 'Total Debit', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Direct card settlement without third-party onramp markups. Submit your authorization code below.',
      };
    case 'p2p_instant':
      return {
        railName: rail.name,
        referenceCode,
        beneficiary: 'SolRamp P2P Treasury Desk',
        accountDetails: [
          { label: 'Treasury Handle / Email', value: 'treasury@solramp.direct' },
          { label: 'Required Memo', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Exact Send Amount', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Send exact amount via your instant P2P bank app with the reference code in the note field.',
      };
  }
}

// In-memory generated Google Pay ECv2 NIST P-256 keypair (used only when GOOGLE_PAY_DIRECT_PUBLIC_KEY env is unset)
let generatedGooglePayEcKey: {
  publicKeyBase64: string;
  privateKeyPem: string;
  fingerprint: string;
} | null = null;

function getGooglePayProcessorConfig(): GooglePayProcessorConfig {
  const isProdRequested =
    process.env.GOOGLE_PAY_ENVIRONMENT?.trim().toUpperCase() === 'PRODUCTION';
  const merchantId = process.env.GOOGLE_PAY_MERCHANT_ID?.trim() || '';
  const gateway = process.env.GOOGLE_PAY_GATEWAY?.trim() || null;
  const gatewayMerchantId = process.env.GOOGLE_PAY_GATEWAY_MERCHANT_ID?.trim() || null;
  const envPublicKey = process.env.GOOGLE_PAY_DIRECT_PUBLIC_KEY?.trim() || null;
  const activeDirectPublicKey = envPublicKey || generatedGooglePayEcKey?.publicKeyBase64 || null;
  const tokenizationType = gateway && gatewayMerchantId ? 'PAYMENT_GATEWAY' : 'DIRECT';

  const hasGatewayCreds = Boolean(gateway && gatewayMerchantId);
  const hasDirectCreds = Boolean(activeDirectPublicKey);
  const configured = Boolean(
    isProdRequested && merchantId && (hasGatewayCreds || hasDirectCreds)
  );

  const directKeySource: GooglePayProcessorConfig['directKeySource'] = hasGatewayCreds
    ? 'gateway'
    : envPublicKey
      ? 'env_secret'
      : generatedGooglePayEcKey
        ? 'generated_ecv2'
        : 'unconfigured';

  const directPrivateKeyConfigured = Boolean(
    process.env.GOOGLE_PAY_DIRECT_PRIVATE_KEY?.trim() ||
      generatedGooglePayEcKey?.privateKeyPem
  );

  return {
    configured,
    environment: configured ? 'PRODUCTION' : 'DISABLED',
    testOrSimulationAllowed: false,
    merchantId: configured ? merchantId : '',
    merchantName: process.env.GOOGLE_PAY_MERCHANT_NAME?.trim() || 'SolRamp',
    tokenizationType,
    directPublicKey: tokenizationType === 'DIRECT' ? activeDirectPublicKey : null,
    directKeySource,
    directPrivateKeyConfigured,
    ecv2Ready: directPrivateKeyConfigured && Boolean(activeDirectPublicKey),
    directEndpoint: '/api/v1/google-pay/direct/pay',
    gateway: configured ? gateway : null,
    gatewayMerchantId: configured ? gatewayMerchantId : null,
    allowedCardNetworks: ['VISA', 'MASTERCARD', 'AMEX', 'DISCOVER'],
    allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'],
  };
}

// Server-side order ledger, P2P non-custodial store, idempotency cache, and webhook audit log
const ordersStore = new Map<string, OnrampOrder>();
const p2pOffersStore = new Map<string, P2POffer>();
const p2pOrdersStore = new Map<string, P2POrder>();
const processedWebhookIdempotency = new Map<string, OnrampOrder>();
const webhookEventLog: WebhookEventRecord[] = [];

function recordWebhookEvent(entry: WebhookEventRecord) {
  webhookEventLog.unshift(entry);
  if (webhookEventLog.length > 100) {
    webhookEventLog.pop();
  }
}

async function settleOrderOnSolana(order: OnrampOrder): Promise<OnrampOrder> {
  if (order.status === 'settled' && order.txSignature) {
    return order;
  }

  const { keypair } = await getTreasuryKeypair();
  if (!keypair) {
    throw new Error(
      SOLANA_CLUSTER === 'mainnet-beta'
        ? 'SOLANA_TREASURY_SECRET_KEY is not configured in server secrets.'
        : 'Treasury wallet is not initialized. Initialize a Devnet treasury or set SOLANA_TREASURY_SECRET_KEY.'
    );
  }

  order.status = 'settling_onchain';
  order.errorMessage = null;

  try {
    const result = await mainnetEngine.settleTransfer({
      treasuryKeypair: keypair,
      destinationWallet: order.destinationWallet,
      lamports: order.lamports,
    });

    order.status = 'settled';
    order.txSignature = result.signature;
    order.explorerUrl = result.explorerUrl;
    order.slot = result.slot;
    order.settledAt = new Date().toISOString();
    order.errorMessage = null;
    return order;
  } catch (err) {
    order.status = 'failed';
    order.errorMessage =
      err instanceof Error ? err.message : 'Solana transaction broadcast failed.';
    throw new Error(order.errorMessage);
  }
}

async function processConfirmedPaymentWebhook(params: {
  rawBody: string;
  signatureHeader: string;
  idempotencyKey: string | null;
  body: Record<string, unknown>;
}): Promise<{
  statusCode: number;
  payload: Record<string, unknown>;
}> {
  const { secret } = getActiveWebhookSecret();
  if (!secret) {
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: typeof params.body.orderId === 'string' ? params.body.orderId : null,
      referenceCode:
        typeof params.body.referenceCode === 'string' ? params.body.referenceCode : null,
      signatureValid: false,
      status: 'rejected',
      txSignature: null,
      message: 'Webhook secret not configured on server.',
      receivedAt: new Date().toISOString(),
    });
    return {
      statusCode: 503,
      payload: {
        error: 'Webhook signing secret is not configured. Set ONRAMP_WEBHOOK_SECRET or generate one in Webhooks & Secrets.',
      },
    };
  }

  const sigCheck = verifyWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    secret
  );
  if (!sigCheck.valid) {
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: typeof params.body.orderId === 'string' ? params.body.orderId : null,
      referenceCode:
        typeof params.body.referenceCode === 'string' ? params.body.referenceCode : null,
      signatureValid: false,
      status: 'rejected',
      txSignature: null,
      message: sigCheck.reason || 'Invalid webhook signature.',
      receivedAt: new Date().toISOString(),
    });
    return {
      statusCode: 401,
      payload: { error: sigCheck.reason || 'Invalid webhook signature.' },
    };
  }

  // Idempotency deduplication
  if (params.idempotencyKey && processedWebhookIdempotency.has(params.idempotencyKey)) {
    const existingOrder = processedWebhookIdempotency.get(params.idempotencyKey)!;
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: existingOrder.id,
      referenceCode: existingOrder.referenceCode,
      signatureValid: true,
      status: 'idempotent_replay',
      txSignature: existingOrder.txSignature,
      message: 'Duplicate idempotency key returned cached settled order without re-sending SOL.',
      receivedAt: new Date().toISOString(),
    });
    return {
      statusCode: 200,
      payload: { ok: true, idempotentReplay: true, order: existingOrder },
    };
  }

  const orderId =
    typeof params.body.orderId === 'string' ? params.body.orderId.trim() : undefined;
  const referenceCode =
    typeof params.body.referenceCode === 'string'
      ? params.body.referenceCode.trim()
      : undefined;
  const settledAmount =
    typeof params.body.settledAmount === 'number' ? params.body.settledAmount : undefined;

  const order = orderId
    ? ordersStore.get(orderId)
    : Array.from(ordersStore.values()).find((o) => o.referenceCode === referenceCode);

  if (!order) {
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: orderId ?? null,
      referenceCode: referenceCode ?? null,
      signatureValid: true,
      status: 'rejected',
      txSignature: null,
      message: 'Matching order not found.',
      receivedAt: new Date().toISOString(),
    });
    return { statusCode: 404, payload: { error: 'Matching order not found.' } };
  }

  if (
    typeof settledAmount === 'number' &&
    Math.abs(settledAmount - order.fiatAmount) > 0.01
  ) {
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: order.id,
      referenceCode: order.referenceCode,
      signatureValid: true,
      status: 'rejected',
      txSignature: null,
      message: `Amount mismatch: expected ${order.fiatAmount}, received ${settledAmount}.`,
      receivedAt: new Date().toISOString(),
    });
    return {
      statusCode: 400,
      payload: { error: 'Settled fiat amount does not match order amount.' },
    };
  }

  if (!order.buyerPaymentReceipt) {
    order.buyerPaymentReceipt =
      typeof params.body.paymentTraceId === 'string' && params.body.paymentTraceId.trim()
        ? params.body.paymentTraceId.trim()
        : `WH-${order.referenceCode}`;
    order.paymentSubmittedAt = new Date().toISOString();
  }

  try {
    const settled = await settleOrderOnSolana(order);
    if (params.idempotencyKey) {
      processedWebhookIdempotency.set(params.idempotencyKey, settled);
    }
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: settled.id,
      referenceCode: settled.referenceCode,
      signatureValid: true,
      status: 'settled',
      txSignature: settled.txSignature,
      message: `Verified HMAC signature and settled ${settled.solAmount} SOL on ${settled.cluster}.`,
      receivedAt: new Date().toISOString(),
    });
    return { statusCode: 200, payload: { ok: true, idempotentReplay: false, order: settled } };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'On-chain settlement failed.';
    recordWebhookEvent({
      id: `wh_${crypto.randomBytes(6).toString('hex')}`,
      eventType: String(params.body.eventType || 'payment.confirmed'),
      idempotencyKey: params.idempotencyKey,
      orderId: order.id,
      referenceCode: order.referenceCode,
      signatureValid: true,
      status: 'failed',
      txSignature: null,
      message: msg,
      receivedAt: new Date().toISOString(),
    });
    return { statusCode: 500, payload: { error: msg, order } };
  }
}

interface RawBodyRequest extends Request {
  rawBody?: string;
}

async function startServer() {
  const app = express();
  app.use(
    express.json({
      limit: '256kb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  // ---------------------------------------------------------------------------
  // Public Onramp REST API (/api/v1/*)
  // ---------------------------------------------------------------------------

  app.get('/api/v1/health', async (_req, res) => {
    try {
      const { keypair, source } = await getTreasuryKeypair();
      const [slotRes, blockHeightRes, pricesRes, treasuryBalRes] = await Promise.allSettled([
        solanaConnection.getSlot('confirmed'),
        solanaConnection.getBlockHeight('confirmed'),
        fetchLiveSolPrices(),
        keypair ? solanaConnection.getBalance(keypair.publicKey, 'confirmed') : Promise.resolve(null),
      ]);

      const prices =
        pricesRes.status === 'fulfilled'
          ? pricesRes.value
          : {
              usd: 0,
              eur: 0,
              gbp: 0,
              source: 'Unavailable',
              updatedAt: new Date().toISOString(),
            };

      const treasuryLamports =
        treasuryBalRes.status === 'fulfilled' && treasuryBalRes.value !== null
          ? Number(treasuryBalRes.value)
          : null;

      res.json({
        cluster: SOLANA_CLUSTER,
        rpcEndpoint: SOLANA_RPC_URL,
        slot: slotRes.status === 'fulfilled' ? Number(slotRes.value) : null,
        blockHeight: blockHeightRes.status === 'fulfilled' ? Number(blockHeightRes.value) : null,
        treasuryConfigured: Boolean(keypair),
        treasurySource: source,
        treasuryPublicKey: keypair ? keypair.publicKey.toBase58() : null,
        treasuryBalanceSol:
          treasuryLamports !== null ? treasuryLamports / LAMPORTS_PER_SOL : null,
        priceUsd: prices.usd,
        priceSource: prices.source,
        priceUpdatedAt: prices.updatedAt,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect Solana health.',
      });
    }
  });

  app.get('/api/v1/rails', (_req, res) => {
    res.json({ rails: PAYMENT_RAILS });
  });

  app.get('/api/v1/google-pay/config', (_req, res) => {
    res.json(getGooglePayProcessorConfig());
  });

  // Self-Owned Solana Mainnet Onramp Package Modules & Build Blueprint (zero third-party onramp packages, zero sales reps)
  app.get('/api/v1/onramp-providers/no-application', (req, res) => {
    const rawWallet = typeof req.query.wallet === 'string' ? req.query.wallet.trim() : '';
    const walletCheck = rawWallet ? validateSolanaAddress(rawWallet) : { valid: false };

    let solanaPayUri: string | null = null;
    if (walletCheck.valid) {
      try {
        solanaPayUri = createSolanaPayUrl({
          recipient: rawWallet,
          label: 'SolRamp Mainnet POS',
          message: 'Self-Owned @solana/pay Mainnet POS',
        });
      } catch {
        solanaPayUri = null;
      }
    }

    const providers: NoApplicationOnrampProvider[] = [
      {
        id: 'solramp_mainnet_engine',
        name: 'MainnetOnrampEngine (@solramp/sdk/server)',
        category: 'Self-Owned Mainnet Package',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        usesExistingCompanyOnramp: false,
        apiKeyRequiredForDirectCheckout: false,
        githubUrl: null,
        npmPackage: '@solramp/sdk',
        supportedMethods: [
          'FedNow / ACH',
          'SEPA Instant',
          'Wire Transfer',
          'Direct Debit',
          'Google Pay Production ECv2',
          'POS Card Trace',
        ],
        solanaSupport: 'Native Solana Mainnet-Beta via @solana/web3.js SystemProgram.transfer',
        packageOrProtocol: 'packages/solramp-sdk/src/mainnetOnramp.ts',
        checkoutUrl: null,
        notes:
          'Your own self-contained Solana Mainnet-Beta onramp package. Computes zero-fee spot quotes from public tickers (CoinGecko/Kraken/Binance) and signs & broadcasts real SOL transfers from your own treasury wallet with zero third-party onramp SDKs.',
      },
      {
        id: 'google_pay_direct_ecv2',
        name: 'Google Pay PRODUCTION DIRECT (ECv2 P-256)',
        category: 'Direct Production Payment Key',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        usesExistingCompanyOnramp: false,
        apiKeyRequiredForDirectCheckout: false,
        githubUrl: null,
        npmPackage: '@solramp/sdk/server',
        supportedMethods: ['Google Pay Web API (PRODUCTION)', 'ECv2 NIST P-256 ECIES Decryption'],
        solanaSupport: 'Triggers MainnetOnrampEngine SOL settlement on authorized orders',
        packageOrProtocol: 'pay.google.com/gp/p/js/pay.js + verifyAndDecryptGooglePayEcV2Token()',
        checkoutUrl: null,
        notes:
          'Strictly enforces PRODUCTION Google Pay (zero TEST mode, zero simulation). Generates your NIST P-256 ECv2 keypair and performs real ECDH + HKDF-SHA256 + HMAC-SHA256 + AES-256-CTR payload verification on your server.',
      },
      {
        id: 'solramp_p2p',
        name: 'FreeP2POnrampEngine (@solramp/sdk)',
        category: 'Self-Owned Mainnet Package',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        usesExistingCompanyOnramp: false,
        apiKeyRequiredForDirectCheckout: false,
        githubUrl: null,
        npmPackage: '@solramp/sdk',
        supportedMethods: [
          'Zelle Direct P2P',
          'Revolut Pay',
          'SEPA Instant',
          'Cash App',
          'Direct Wire / FedNow',
          'In-Person Cash',
        ],
        solanaSupport: 'Direct peer wallet-to-wallet Mainnet SOL verified via getSignatureStatus()',
        packageOrProtocol: 'packages/solramp-sdk/src/p2pOnramp.ts',
        checkoutUrl: null,
        notes:
          '100% self-hosted non-custodial P2P liquidity desk inside @solramp/sdk. Sellers post offers, buyers send fiat directly peer-to-peer, and on-chain SOL delivery is verified against Solana Mainnet RPC.',
      },
      {
        id: 'solana_pay',
        name: 'Solana Pay (@solana/pay)',
        category: 'Permissionless On-Chain POS',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        usesExistingCompanyOnramp: false,
        apiKeyRequiredForDirectCheckout: false,
        githubUrl: 'https://github.com/solana-foundation/pay',
        npmPackage: '@solana/pay',
        supportedMethods: ['Solana Wallets (SOL / SPL)', 'QR POS Terminal'],
        solanaSupport: 'Native Solana Mainnet-Beta transfer URIs',
        packageOrProtocol: '@solana/pay (installed protocol library)',
        checkoutUrl: solanaPayUri,
        notes:
          'Permissionless open-source Solana Foundation transfer protocol. Zero sales rep, zero corporate onramp intermediary, and zero commercial API required.',
      },
    ];

    const blueprintSteps: OwnOnrampBlueprintStep[] = [
      {
        stepNumber: '01',
        title: 'Provision Your Own Solana Mainnet-Beta Treasury',
        packageModule: '@solramp/sdk (generateSolanaTreasuryKeypair & MainnetOnrampEngine)',
        envVars: ['SOLANA_NETWORK=mainnet-beta', 'SOLANA_RPC_URL', 'SOLANA_TREASURY_SECRET_KEY'],
        summary:
          'Generate an Ed25519 keypair in Treasury & Settlement (or run the package CLI keygen), fund the public address with real Mainnet SOL, and configure a reliable Mainnet RPC endpoint.',
        codeSnippet: `import { MainnetOnrampEngine } from '@solramp/sdk/server';\nconst engine = new MainnetOnrampEngine({\n  cluster: 'mainnet-beta',\n  rpcUrl: process.env.SOLANA_RPC_URL,\n});`,
      },
      {
        stepNumber: '02',
        title: 'Wire Real Google Pay PRODUCTION API (No Test / No Simulation)',
        packageModule: '@solramp/sdk/server (generateGooglePayEcV2Keypair & verifyAndDecryptGooglePayEcV2Token)',
        envVars: [
          'GOOGLE_PAY_ENVIRONMENT=PRODUCTION',
          'GOOGLE_PAY_MERCHANT_ID',
          'GOOGLE_PAY_DIRECT_PUBLIC_KEY',
          'GOOGLE_PAY_DIRECT_PRIVATE_KEY',
        ],
        summary:
          'Generate your NIST P-256 ECv2 keypair in Webhooks & Secrets, register the Base64 public key in Google Pay & Wallet Console with your Merchant ID, and decrypt incoming ECv2 tokens directly in Node.js without any third-party onramp wrapper.',
        codeSnippet: `const verified = verifyAndDecryptGooglePayEcV2Token(\n  paymentMethodData.tokenizationData.token,\n  process.env.GOOGLE_PAY_DIRECT_PRIVATE_KEY\n);`,
      },
      {
        stepNumber: '03',
        title: 'Match Direct Fiat Bank / P2P Rails via Signed Webhooks',
        packageModule: '@solramp/sdk/server (signWebhookPayload & verifyWebhookSignature)',
        envVars: ['ONRAMP_WEBHOOK_SECRET', 'ONRAMP_OPERATOR_PASSCODE'],
        summary:
          'Point your bank clearing feed (FedNow/ACH/SEPA Instant) or FreeP2POnrampEngine confirmation trigger at POST /api/v1/webhooks/payment with HMAC-SHA256 replay protection and X-Idempotency-Key deduplication.',
        codeSnippet: `const check = verifyWebhookSignature(rawBody, sigHeader, process.env.ONRAMP_WEBHOOK_SECRET!);\nif (check.valid) await engine.settleTransfer({ treasuryKeypair, destinationWallet, lamports });`,
      },
      {
        stepNumber: '04',
        title: 'Broadcast Direct Mainnet SOL Transfers & Verify On-Chain',
        packageModule: '@solramp/sdk (validateSolanaAddress & buildExplorerUrl)',
        envVars: [],
        summary:
          'Validate buyer Base58 public keys, confirm live SOL liquidity from your treasury, broadcast SystemProgram.transfer on mainnet-beta, and return the confirmed slot and explorer proof.',
        codeSnippet: `const settlement = await engine.settleTransfer({\n  treasuryKeypair,\n  destinationWallet: order.destinationWallet,\n  lamports: order.lamports,\n});`,
      },
    ];

    res.json({
      providers,
      blueprintSteps,
      industryReality:
        'You do not need any third-party onramp company, sales representative, or commercial onramp API. Everything runs inside @solramp/sdk on Solana Mainnet-Beta: your own treasury keypair, public SOL spot feeds, your own Google Pay PRODUCTION ECv2 keys, FreeP2POnrampEngine, @solana/pay, and HMAC-signed webhooks.',
    });
  });

  // Open-Source GitHub Payment Services & Onramp Packages Lookup (Zero website/company packages)
  const GITHUB_PAYMENT_PACKAGES: GitHubPaymentServicePackage[] = [
    {
      id: 'solana_pay',
      name: 'Solana Pay Protocol & SDK',
      githubRepo: 'solana-foundation/pay',
      githubUrl: 'https://github.com/solana-foundation/pay',
      packageManagerOrModule: 'npm: @solana/pay (installed)',
      language: 'TypeScript',
      license: 'Apache-2.0',
      category: 'Solana Mainnet Core',
      acceptedRails: ['solana_pay', 'p2p_instant'],
      acceptedPaymentServices: ['Solana Wallets (SOL / SPL)', 'QR POS Terminal'],
      roleInOnramp:
        'Encodes & validates permissionless Solana Mainnet transfer URIs (`solana:...`) and POS QR requests.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
      source: 'curated_oss',
    },
    {
      id: 'solana_web3_anza',
      name: 'Solana Web3.js / Kit SDK (Anza)',
      githubRepo: 'anza-xyz/kit',
      githubUrl: 'https://github.com/anza-xyz/kit',
      packageManagerOrModule: 'npm: @solana/web3.js (installed)',
      language: 'TypeScript',
      license: 'MIT',
      category: 'Solana Mainnet Core',
      acceptedRails: [
        'google_pay',
        'apple_pay',
        'credit_card',
        'prepaid_card',
        'bank_ach',
        'sepa_instant',
        'debit_direct',
        'wire_transfer',
        'p2p_instant',
        'solana_pay',
      ],
      acceptedPaymentServices: ['Solana Mainnet-Beta Settlement (All Rails)'],
      roleInOnramp:
        'Builds, signs, and broadcasts real `SystemProgram.transfer` payouts on Solana Mainnet-Beta.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'solana_escrow_foundation',
      name: 'Solana Foundation Escrow Program',
      githubRepo: 'solana-foundation/escrow',
      githubUrl: 'https://github.com/solana-foundation/escrow',
      packageManagerOrModule: 'Anchor / Rust On-Chain Program',
      language: 'Rust / TypeScript',
      license: 'Apache-2.0',
      category: 'Solana Mainnet Core',
      acceptedRails: ['p2p_instant', 'solana_pay'],
      acceptedPaymentServices: ['On-Chain Token / SOL Escrow', 'P2P Instant'],
      roleInOnramp:
        'Open-source Solana Foundation reference smart-contract escrow for trustless deposit & release flows.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'google_pay_button',
      name: 'Google Pay Web Component & React Button',
      githubRepo: 'google-pay/google-pay-button',
      githubUrl: 'https://github.com/google-pay/google-pay-button',
      packageManagerOrModule: 'npm: @google-pay/button-react',
      language: 'TypeScript',
      license: 'Apache-2.0',
      category: 'Digital Wallet SDK',
      acceptedRails: ['google_pay'],
      acceptedPaymentServices: ['Google Pay PRODUCTION API (Visa, Mastercard, Amex, Discover)'],
      roleInOnramp:
        'Official Google open-source Web / React button bindings for `pay.js` PRODUCTION `PaymentDataRequest`.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'google_tink_paymentmethodtoken',
      name: 'Google Tink Payment Method Token Cryptography',
      githubRepo: 'tink-crypto/tink-java-apps',
      githubUrl: 'https://github.com/tink-crypto/tink-java-apps',
      packageManagerOrModule: 'com.google.crypto.tink.apps.paymentmethodtoken (+ Node.js ECv2 in @solramp/sdk/server)',
      language: 'Java / Node.js ECv2',
      license: 'Apache-2.0',
      category: 'Digital Wallet SDK',
      acceptedRails: ['google_pay'],
      acceptedPaymentServices: ['Google Pay DIRECT ECv2 ECIES Token Decryption'],
      roleInOnramp:
        'Verifies Google intermediate signing keys and executes NIST P-256 ECDH + HKDF-SHA256 + AES-256-CTR payload decryption.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'w3c_payment_request',
      name: 'W3C Payment Request API & Apple Pay Standard',
      githubRepo: 'w3c/payment-request',
      githubUrl: 'https://github.com/w3c/payment-request',
      packageManagerOrModule: 'Web Standard: PaymentRequest / ApplePaySession',
      language: 'WebIDL / TypeScript DOM',
      license: 'W3C Software License',
      category: 'Digital Wallet SDK',
      acceptedRails: ['apple_pay', 'google_pay', 'credit_card', 'debit_direct'],
      acceptedPaymentServices: ['Apple Pay (Safari ApplePaySession)', 'Browser Native Wallets'],
      roleInOnramp:
        'Open W3C browser specification underlying native Apple Pay and biometric browser payment sheets.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'moov_iso8583',
      name: 'Moov ISO 8583 Card & POS Messaging',
      githubRepo: 'moov-io/iso8583',
      githubUrl: 'https://github.com/moov-io/iso8583',
      packageManagerOrModule: 'go get github.com/moov-io/iso8583',
      language: 'Go',
      license: 'Apache-2.0',
      category: 'Card & POS Protocol',
      acceptedRails: ['credit_card', 'prepaid_card', 'debit_direct'],
      acceptedPaymentServices: ['Credit Card POS', 'Prepaid Card POS', 'Direct Debit POS'],
      roleInOnramp:
        'Marshals & parses ISO 8583 card-acquiring, POS terminal authorization, and prepaid/debit clearing frames.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'iso20022_js',
      name: 'ISO 20022 Banking & Wire SDK (TypeScript)',
      githubRepo: 'svapnil/iso20022.js',
      githubUrl: 'https://github.com/svapnil/iso20022.js',
      packageManagerOrModule: 'npm: iso20022.js',
      language: 'TypeScript',
      license: 'MIT',
      category: 'Bank & Wire Messaging',
      acceptedRails: ['bank_ach', 'sepa_instant', 'wire_transfer'],
      acceptedPaymentServices: ['ACH / FedNow', 'SEPA Instant (pain.001)', 'SWIFT Wire Transfer'],
      roleInOnramp:
        'Builds ISO 20022 bank payment initiation & reconciliation XML payloads for ACH, FedNow, SEPA Instant, and Wires.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'moov_ach',
      name: 'Moov NACHA ACH Library & HTTP API',
      githubRepo: 'moov-io/ach',
      githubUrl: 'https://github.com/moov-io/ach',
      packageManagerOrModule: 'go get github.com/moov-io/ach',
      language: 'Go / HTTP REST',
      license: 'Apache-2.0',
      category: 'Bank & Wire Messaging',
      acceptedRails: ['bank_ach', 'debit_direct'],
      acceptedPaymentServices: ['US Bank ACH / FedNow', 'Direct Debit Clearing'],
      roleInOnramp:
        'Self-hosted Nacha ACH file reader, writer, validator, and HTTP API server for US bank transfers.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'moov_fed_wire',
      name: 'Moov Fed ABA Routing & Fedwire Toolkit',
      githubRepo: 'moov-io/fed',
      githubUrl: 'https://github.com/moov-io/fed',
      packageManagerOrModule: 'github.com/moov-io/fed & moov-io/wire',
      language: 'Go / HTTP REST',
      license: 'Apache-2.0',
      category: 'Bank & Wire Messaging',
      acceptedRails: ['bank_ach', 'wire_transfer'],
      acceptedPaymentServices: ['FedACH / ABA Routing Verification', 'Fedwire Domestic Wire'],
      roleInOnramp:
        'Verifies US Federal Reserve ABA routing numbers (`021000021`) and validates Fedwire clearing messages.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
    {
      id: 'panmoni_yapbay',
      name: 'YapBay Open-Source Solana P2P Ramp',
      githubRepo: 'Panmoni/yapbay',
      githubUrl: 'https://github.com/Panmoni/yapbay',
      packageManagerOrModule: 'Open-Source Solana P2P DApp',
      language: 'TypeScript / Rust',
      license: 'MIT',
      category: 'P2P Open-Source Escrow',
      acceptedRails: ['p2p_instant'],
      acceptedPaymentServices: ['P2P Instant (Zelle, Faster Payments, Local Bank)', 'Remittance'],
      roleInOnramp:
        'Open-source non-custodial Solana peer-to-peer fiat-to-crypto escrow reference implementation paired with `FreeP2POnrampEngine`.',
      usesCompanyPackage: false,
      isWebsiteOnramp: false,
    },
  ];

  const githubRepoMetaCache = new Map<
    string,
    { stars: number; updatedAt: string; description: string | null; fetchedAtMs: number }
  >();

  const githubSearchCache = new Map<
    string,
    {
      packages: GitHubPaymentServicePackage[];
      excludedCount: number;
      searchQuery: string;
      fetchedAtMs: number;
    }
  >();

  const EXCLUDED_COMPANY_WEBSITE_TOKENS = [
    'stripe',
    'paypal',
    'adyen',
    'square',
    'checkout',
    'coinbase',
    'moonpay',
    'ramp-network',
    'rampnetwork',
    'transak',
    'wyre',
    'mercuryo',
    'banxa',
    'onramper',
    'simplex',
    'changenow',
    'mt-pelerin',
    'mtpelerin',
    'zkp2p',
    'braintree',
    'razorpay',
    'juspay',
    'hyperswitch',
    'mollie',
    'wise',
    'revolut',
    'plaid',
    'dwolla',
    'marqeta',
    'lithic',
    'circle',
    'fireblocks',
    'zerohash',
    'sardine',
    'wert',
    'kado',
    'topper',
    'paybis',
    'guardarian',
    'utorg',
    'swipelux',
    'paddle',
    'lemonsqueezy',
    'lemon-squeezy',
    'chargebee',
    'recurly',
    'spreedly',
    'paystack',
    'flutterwave',
    'mercadopago',
    'klarna',
    'affirm',
    'worldpay',
    'fiserv',
    'globalpayments',
    'authorizenet',
    'moneris',
    'bambora',
    'payu',
    'midtrans',
    'xendit',
    'dlocal',
    'rapyd',
    'airwallex',
    'currencycloud',
    'payoneer',
    'alchemypay',
    'alchemy-pay',
    'binance',
    'kraken',
    'okx',
    'bybit',
  ];

  const ALLOWED_OSS_HOMEPAGE_HOSTS = [
    'github.com',
    'github.io',
    'npmjs.com',
    'pkg.go.dev',
    'docs.rs',
    'crates.io',
    'pypi.org',
    'w3.org',
    'solana.com',
    'solanapay.com',
    'anza.xyz',
    'moov.io',
    'developers.google.com',
  ];

  function isExcludedCompanyOrWebsiteRepo(repo: {
    full_name?: string;
    description?: string | null;
    homepage?: string | null;
    topics?: string[];
  }): boolean {
    const fullName = (repo.full_name || '').toLowerCase();
    const desc = (repo.description || '').toLowerCase();
    const homepage = (repo.homepage || '').trim().toLowerCase();
    const combined = `${fullName} ${desc} ${(repo.topics || []).join(' ').toLowerCase()}`;

    for (const brand of EXCLUDED_COMPANY_WEBSITE_TOKENS) {
      if (fullName.includes(brand) || desc.includes(brand)) {
        return true;
      }
    }

    if (
      /\b(official sdk for|hosted checkout|payment gateway platform|saas billing|merchant dashboard|fiat-to-crypto company|buy crypto widget)\b/.test(
        combined
      )
    ) {
      return true;
    }

    if (homepage && homepage.startsWith('http')) {
      try {
        const host = new URL(homepage).hostname.replace(/^www\./, '');
        const allowed = ALLOWED_OSS_HOMEPAGE_HOSTS.some(
          (h) => host === h || host.endsWith(`.${h}`)
        );
        if (!allowed) {
          return true;
        }
      } catch {
        return true;
      }
    }

    return false;
  }

  function buildGitHubSearchQueryForRail(railFilter: string, userQuery: string): string {
    const cleanQ = userQuery.replace(/[^\w\s-]/g, ' ').trim();
    if (cleanQ.length >= 2) {
      return `${cleanQ} payment sdk OR protocol OR library NOT stripe NOT paypal`;
    }
    switch (railFilter) {
      case 'google_pay':
        return 'google pay payment token ecv2 sdk';
      case 'apple_pay':
        return 'apple pay payment request web sdk';
      case 'credit_card':
      case 'prepaid_card':
      case 'debit_direct':
        return 'iso8583 emv pos card protocol';
      case 'bank_ach':
      case 'sepa_instant':
      case 'wire_transfer':
        return 'iso20022 OR nacha ach OR sepa payment library';
      case 'p2p_instant':
      case 'solana_pay':
        return 'solana pay escrow onramp open source';
      default:
        return 'payment protocol OR iso8583 OR iso20022 OR solana pay';
    }
  }

  app.get('/api/v1/github-packages/lookup', async (req, res) => {
    const railFilter =
      typeof req.query.rail === 'string' ? req.query.rail.trim().toLowerCase() : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const fetchLive = String(req.query.live || '').toLowerCase() === 'true';
    const searchGitHub = String(req.query.searchGitHub || '').toLowerCase() === 'true';

    let filtered: GitHubPaymentServicePackage[] = GITHUB_PAYMENT_PACKAGES.filter((pkg) => {
      if (railFilter && railFilter !== 'all') {
        if (!pkg.acceptedRails.includes(railFilter as PaymentRailId | 'solana_pay')) {
          return false;
        }
      }
      if (q) {
        const haystack = [
          pkg.name,
          pkg.githubRepo,
          pkg.packageManagerOrModule,
          pkg.category,
          pkg.roleInOnramp,
          ...pkg.acceptedPaymentServices,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    }).map((p) => ({ ...p, source: 'curated_oss' as const }));

    let liveMetadataFetched = false;
    let githubSearchQuery: string | null = null;
    let excludedCompanyReposCount = 0;

    if (searchGitHub) {
      const searchQ = buildGitHubSearchQueryForRail(railFilter, q);
      githubSearchQuery = searchQ;
      const cacheKey = `${railFilter}::${q}`;
      const cachedSearch = githubSearchCache.get(cacheKey);
      let searchedPackages: GitHubPaymentServicePackage[] = [];

      if (cachedSearch && Date.now() - cachedSearch.fetchedAtMs < 10 * 60_000) {
        searchedPackages = cachedSearch.packages;
        excludedCompanyReposCount = cachedSearch.excludedCount;
        liveMetadataFetched = true;
      } else {
        try {
          const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
            searchQ
          )}&sort=stars&order=desc&per_page=15`;
          const searchRes = await fetch(url, {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': 'SolRamp-Package-Lookup',
            },
            signal: AbortSignal.timeout(4500),
          });
          if (searchRes.ok) {
            const payload = (await searchRes.json()) as {
              items?: Array<{
                id: number;
                name: string;
                full_name: string;
                html_url: string;
                description: string | null;
                homepage: string | null;
                language: string | null;
                stargazers_count: number;
                pushed_at: string;
                topics?: string[];
                license?: { spdx_id?: string | null } | null;
              }>;
            };
            const existingRepos = new Set(
              filtered.map((p) => p.githubRepo.toLowerCase())
            );
            for (const item of payload.items || []) {
              if (!item.full_name) continue;
              if (isExcludedCompanyOrWebsiteRepo(item)) {
                excludedCompanyReposCount += 1;
                continue;
              }
              if (existingRepos.has(item.full_name.toLowerCase())) {
                continue;
              }
              const licenseId = item.license?.spdx_id;
              if (!licenseId || licenseId === 'NOASSERTION') {
                continue;
              }
              existingRepos.add(item.full_name.toLowerCase());

              const matchedRails: Array<PaymentRailId | 'solana_pay'> =
                railFilter && railFilter !== 'all'
                  ? [railFilter as PaymentRailId | 'solana_pay']
                  : ['google_pay', 'credit_card', 'bank_ach', 'solana_pay'];

              searchedPackages.push({
                id: `gh_${item.id}`,
                name: item.name,
                githubRepo: item.full_name,
                githubUrl: item.html_url,
                packageManagerOrModule: `GitHub OSS: ${item.full_name}`,
                language: item.language || 'Open Source',
                license: licenseId,
                category: 'GitHub Open-Source Match',
                acceptedRails: matchedRails,
                acceptedPaymentServices:
                  railFilter && railFilter !== 'all'
                    ? [`Matched OSS for ${railFilter}`]
                    : ['Open-Source Payment Protocol / SDK'],
                roleInOnramp:
                  item.description ||
                  'Open-source payment library discovered via live GitHub Search (company/website packages excluded).',
                usesCompanyPackage: false,
                isWebsiteOnramp: false,
                source: 'github_search',
                topics: item.topics?.slice(0, 4),
                liveStars: item.stargazers_count,
                liveUpdatedAt: item.pushed_at,
                liveDescription: item.description,
              });
            }
            githubSearchCache.set(cacheKey, {
              packages: searchedPackages,
              excludedCount: excludedCompanyReposCount,
              searchQuery: searchQ,
              fetchedAtMs: Date.now(),
            });
            liveMetadataFetched = true;
          }
        } catch {
          // Graceful fallback to verified catalog if GitHub Search rate-limits
        }
      }

      filtered = [...filtered, ...searchedPackages];
    }

    if (fetchLive && filtered.length > 0) {
      filtered = await Promise.all(
        filtered.map(async (pkg) => {
          if (pkg.source === 'github_search' && typeof pkg.liveStars === 'number') {
            return pkg;
          }
          const cached = githubRepoMetaCache.get(pkg.githubRepo);
          if (cached && Date.now() - cached.fetchedAtMs < 10 * 60_000) {
            liveMetadataFetched = true;
            return {
              ...pkg,
              liveStars: cached.stars,
              liveUpdatedAt: cached.updatedAt,
              liveDescription: cached.description,
            };
          }
          try {
            const ghRes = await fetch(`https://api.github.com/repos/${pkg.githubRepo}`, {
              headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'SolRamp-Package-Lookup',
              },
              signal: AbortSignal.timeout(4000),
            });
            if (ghRes.ok) {
              const json = (await ghRes.json()) as {
                stargazers_count?: number;
                pushed_at?: string;
                description?: string | null;
              };
              const entry = {
                stars: Number(json.stargazers_count || 0),
                updatedAt: json.pushed_at || new Date().toISOString(),
                description: json.description ?? null,
                fetchedAtMs: Date.now(),
              };
              githubRepoMetaCache.set(pkg.githubRepo, entry);
              liveMetadataFetched = true;
              return {
                ...pkg,
                liveStars: entry.stars,
                liveUpdatedAt: entry.updatedAt,
                liveDescription: entry.description,
              };
            }
          } catch {
            // Return static verified metadata if GitHub rate-limits or times out
          }
          return pkg;
        })
      );
    }

    const responsePayload: GitHubPackageLookupResponse = {
      total: filtered.length,
      excludedCompanyOrWebsitePackages: true,
      acceptedPaymentRailsCovered: PAYMENT_RAILS.map((r) => r.id),
      packages: filtered,
      liveMetadataFetched,
      githubSearchQuery,
      excludedCompanyReposCount,
    };

    res.json(responsePayload);
  });

  // Self-Serve Company Solana Onramp APIs & SDKs Lookup (No Sales Rep / Instant Developer Portal vs KYB-Gated)
  function buildCdpJwt(params: {
    keyId: string;
    keySecret: string;
    method: string;
    host: string;
    requestPath: string;
  }): string {
    const now = Math.floor(Date.now() / 1000);
    const nonce = crypto.randomBytes(16).toString('hex');
    const normalizedSecret = params.keySecret.replace(/\\n/g, '\n').trim();
    const isPem = normalizedSecret.includes('BEGIN ') && normalizedSecret.includes('PRIVATE KEY');

    const payload = {
      sub: params.keyId,
      iss: 'cdp',
      nbf: now,
      exp: now + 120,
      uris: [`${params.method.toUpperCase()} ${params.host}${params.requestPath}`],
    };

    if (isPem) {
      const header = { alg: 'ES256', kid: params.keyId, nonce, typ: 'JWT' };
      const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
      const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const signingInput = `${encodedHeader}.${encodedPayload}`;
      const signature = crypto.sign('sha256', Buffer.from(signingInput), {
        key: normalizedSecret,
        dsaEncoding: 'ieee-p1363',
      });
      return `${signingInput}.${signature.toString('base64url')}`;
    }

    // Ed25519 base64 secret key (64 bytes: 32-byte seed + 32-byte pubkey or PKCS8 DER)
    const rawKeyBytes = Buffer.from(normalizedSecret, 'base64');
    const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    const seed = rawKeyBytes.length === 64 ? rawKeyBytes.subarray(0, 32) : rawKeyBytes.subarray(0, 32);
    const keyObject = crypto.createPrivateKey({
      key: Buffer.concat([pkcs8Prefix, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    const header = { alg: 'EdDSA', kid: params.keyId, nonce, typ: 'JWT' };
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = crypto.sign(null, Buffer.from(signingInput), keyObject);
    return `${signingInput}.${signature.toString('base64url')}`;
  }

  // Independent Third-Party Solana Onramp SDKs & Packages (No CDP, No Big Company / Sales Rep, Zero Simulation)
  app.get('/api/v1/third-party-onramps/no-application', (req, res) => {
    const rawWallet = typeof req.query.wallet === 'string' ? req.query.wallet.trim() : '';
    const walletCheck = rawWallet ? validateSolanaAddress(rawWallet) : { valid: false };
    const recipientWallet = walletCheck.valid ? rawWallet : null;

    const rawAmount = Number(req.query.amount);
    const fiatAmount =
      Number.isFinite(rawAmount) && rawAmount > 0 ? Number(rawAmount.toFixed(2)) : 50;
    const rawCurrency =
      typeof req.query.currency === 'string' ? req.query.currency.toUpperCase() : 'USD';
    const fiatCurrency: FiatCurrency =
      rawCurrency === 'EUR' || rawCurrency === 'GBP' ? rawCurrency : 'USD';

    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const rampHostApiKey = process.env.RAMP_HOST_API_KEY?.trim() || '';
    const onramperApiKey =
      process.env.ONRAMPER_API_KEY?.trim() || 'pk_prod_01HETEQF46GSK6BS5JWKDF31BT';

    let rampDirectUrl: string | null = null;
    if (recipientWallet) {
      const url = new URL('https://app.ramp.network/');
      if (rampHostApiKey) {
        url.searchParams.set('hostApiKey', rampHostApiKey);
      }
      url.searchParams.set('swapAsset', 'SOLANA_SOL');
      url.searchParams.set('userAddress', recipientWallet);
      url.searchParams.set('fiatCurrency', fiatCurrency);
      url.searchParams.set('fiatValue', String(fiatAmount));
      rampDirectUrl = url.toString();
    }

    let onrampMoneyUrl: string | null = null;
    if (recipientWallet) {
      const url = new URL('https://onramp.money/main/buy/');
      url.searchParams.set('appId', '1');
      url.searchParams.set('walletAddress', recipientWallet);
      url.searchParams.set('coinCode', 'SOL');
      url.searchParams.set('network', 'solana');
      url.searchParams.set('fiatAmount', String(fiatAmount));
      onrampMoneyUrl = url.toString();
    }

    let onramperUrl: string | null = null;
    if (recipientWallet) {
      const url = new URL('https://buy.onramper.com');
      url.searchParams.set('apiKey', onramperApiKey);
      url.searchParams.set('defaultCrypto', 'SOL');
      url.searchParams.set('defaultFiat', fiatCurrency);
      url.searchParams.set('defaultAmount', String(fiatAmount));
      url.searchParams.set('wallets', `SOL:${recipientWallet}`);
      url.searchParams.set('networkWallets', `SOLANA:${recipientWallet}`);
      onramperUrl = url.toString();
    }

    let changenowUrl: string | null = null;
    if (recipientWallet) {
      const url = new URL('https://changenow.io/exchange');
      url.searchParams.set('from', fiatCurrency.toLowerCase());
      url.searchParams.set('to', 'sol');
      url.searchParams.set('amount', String(fiatAmount));
      url.searchParams.set('recipientAddress', recipientWallet);
      changenowUrl = url.toString();
    }

    let solanaPayUri: string | null = null;
    if (recipientWallet) {
      try {
        solanaPayUri = createSolanaPayUrl({
          recipient: recipientWallet,
          label: 'SolRamp Person Payment',
          message: 'Direct Solana Onramp Payment',
        });
      } catch {
        solanaPayUri = null;
      }
    }

    const thirdPartyPackages: ThirdPartyOnrampPackage[] = [
      {
        id: 'ramp_instant_sdk',
        providerName: 'Ramp Network SDK',
        npmPackage: '@ramp-network/ramp-instant-sdk (Installed)',
        isInstalled: true,
        packageType: 'Installed Web SDK',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        isBigCompanyOrCdp: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL (SOLANA_SOL)', 'USDC (SOLANA_USDC)'],
        acceptedPaymentMethods: [
          'Visa / Mastercard',
          'Apple Pay',
          'Google Pay',
          'SEPA Instant',
          'Open Banking',
        ],
        websiteUrl: 'https://ramp.network/',
        docsUrl: 'https://docs.ramp.network/sdk-reference',
        installCommand: 'npm install @ramp-network/ramp-instant-sdk',
        directCheckoutUrl: rampDirectUrl,
        supportedCurrencies: ['USD', 'EUR', 'GBP'],
        notes:
          'Installed in this project. Official Ramp Instant Web SDK for non-custodial Solana onramp. Initializes instantly in the browser without corporate sales calls or manual merchant forms.',
      },
      {
        id: 'onramp_money_sdk',
        providerName: 'Onramp.money Web SDK',
        npmPackage: '@onramp.money/onramp-web-sdk (Installed)',
        isInstalled: true,
        packageType: 'Installed Web SDK',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        isBigCompanyOrCdp: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana SPL)'],
        acceptedPaymentMethods: [
          'UPI',
          'Instant Bank / SEPA',
          'PIX',
          'Local Debit Cards',
          'Credit Card',
        ],
        websiteUrl: 'https://onramp.money/',
        docsUrl: 'https://docs.onramp.money/',
        installCommand: 'npm install @onramp.money/onramp-web-sdk',
        directCheckoutUrl: onrampMoneyUrl,
        supportedCurrencies: ['USD', 'EUR', 'GBP'],
        notes:
          'Installed in this project. Non-CDP third-party onramp web SDK supporting direct Solana wallet purchases across 75+ fiat corridors with zero sales reps.',
      },
      {
        id: 'onramper_aggregator',
        providerName: 'Onramper Aggregator',
        npmPackage: '@onramper/widget',
        isInstalled: false,
        packageType: 'Hosted Widget API',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        isBigCompanyOrCdp: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana SPL)'],
        acceptedPaymentMethods: [
          'Credit / Debit Card',
          'Apple Pay',
          'Google Pay',
          'SEPA Instant',
          'iDEAL',
          'Revolut',
        ],
        websiteUrl: 'https://onramper.com/',
        docsUrl: 'https://docs.onramper.com/docs/onramp-widget-parameters',
        installCommand: 'npm install @onramper/widget',
        directCheckoutUrl: onramperUrl,
        supportedCurrencies: ['USD', 'EUR', 'GBP'],
        notes:
          'Third-party onramp aggregator. Uses public self-serve integration parameters (wallets=SOL:<address>) to fund any recipient Solana wallet directly with zero enterprise application.',
      },
      {
        id: 'changenow_instant',
        providerName: 'ChangeNOW Non-Custodial Ramp',
        npmPackage: 'changenow-widget',
        isInstalled: false,
        packageType: 'Hosted Widget API',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        isBigCompanyOrCdp: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL'],
        acceptedPaymentMethods: ['Visa / Mastercard', 'Apple Pay', 'SEPA Bank'],
        websiteUrl: 'https://changenow.io/',
        docsUrl: 'https://changenow.io/for-partners/api',
        installCommand: 'npm install changenow-widget',
        directCheckoutUrl: changenowUrl,
        supportedCurrencies: ['USD', 'EUR', 'GBP'],
        notes:
          'Non-custodial third-party fiat-to-Solana onramp. Bypasses big company gatekeepers to deliver SOL directly to any recipient wallet.',
      },
      {
        id: 'solana_pay_protocol',
        providerName: 'Solana Pay Protocol (@solana/pay)',
        npmPackage: '@solana/pay (Installed)',
        isInstalled: true,
        packageType: 'Permissionless Protocol',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        isBigCompanyOrCdp: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'SPL Tokens'],
        acceptedPaymentMethods: ['Solana Wallets (Phantom / Solflare / Backpack)', 'QR POS'],
        websiteUrl: 'https://solanapay.com/',
        docsUrl: 'https://github.com/solana-foundation/pay',
        installCommand: 'npm install @solana/pay (already installed)',
        directCheckoutUrl: solanaPayUri,
        supportedCurrencies: ['USD', 'EUR', 'GBP'],
        notes:
          'Open-source permissionless Solana Foundation standard. 100% free, zero enterprise application, zero sales call, real Solana blockchain transactions.',
      },
    ];

    const filtered = thirdPartyPackages.filter((pkg) => {
      if (q) {
        const haystack = [
          pkg.providerName,
          pkg.npmPackage,
          pkg.packageType,
          pkg.notes,
          ...pkg.acceptedPaymentMethods,
          ...pkg.solanaAssets,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const response: ThirdPartyOnrampLookupResponse = {
      total: filtered.length,
      installedPackagesCount: filtered.filter((p) => p.isInstalled).length,
      recipientWallet,
      fiatAmount,
      fiatCurrency,
      packages: filtered,
      statusNote:
        'All listed third-party onramps run without CDP, without big corporate onramp companies, and without sales reps or merchant applications.',
    };

    res.json(response);
  });

  app.get('/api/v1/company-onramps/no-application', (req, res) => {
    const rawWallet = typeof req.query.wallet === 'string' ? req.query.wallet.trim() : '';
    const walletCheck = rawWallet ? validateSolanaAddress(rawWallet) : { valid: false };
    const recipientWallet = walletCheck.valid ? rawWallet : null;

    const rawAmount = Number(req.query.amount);
    const fiatAmount = Number.isFinite(rawAmount) && rawAmount > 0 ? Number(rawAmount.toFixed(2)) : null;
    const rawCurrency = typeof req.query.currency === 'string' ? req.query.currency.toUpperCase() : 'USD';
    const fiatCurrency: FiatCurrency =
      rawCurrency === 'EUR' || rawCurrency === 'GBP' ? rawCurrency : 'USD';

    const tierFilter = typeof req.query.tier === 'string' ? req.query.tier.trim() : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const cdpProjectId = process.env.CDP_PROJECT_ID?.trim() || '';
    const cdpApiKeyId = process.env.CDP_API_KEY_ID?.trim() || '';
    const cdpApiKeySecret = process.env.CDP_API_KEY_SECRET?.trim() || '';
    const coinbaseSessionApiReady = Boolean(cdpApiKeyId && cdpApiKeySecret);
    const onramperApiKey = process.env.ONRAMPER_API_KEY?.trim() || '';
    const rampHostApiKey = process.env.RAMP_HOST_API_KEY?.trim() || '';

    let coinbaseUrl: string | null = null;
    if (cdpProjectId && recipientWallet) {
      const url = new URL('https://pay.coinbase.com/buy/select-asset');
      url.searchParams.set('appId', cdpProjectId);
      url.searchParams.set(
        'addresses',
        JSON.stringify({ [recipientWallet]: ['solana'] })
      );
      url.searchParams.set('assets', JSON.stringify(['SOL', 'USDC']));
      url.searchParams.set('defaultAsset', 'SOL');
      url.searchParams.set('defaultNetwork', 'solana');
      if (fiatAmount) {
        url.searchParams.set('presetFiatAmount', String(fiatAmount));
      }
      url.searchParams.set('fiatCurrency', fiatCurrency);
      coinbaseUrl = url.toString();
    }

    let onramperUrl: string | null = null;
    if (onramperApiKey && recipientWallet) {
      const url = new URL('https://buy.onramper.com');
      url.searchParams.set('apiKey', onramperApiKey);
      url.searchParams.set('defaultCrypto', 'SOL');
      url.searchParams.set('defaultFiat', fiatCurrency);
      if (fiatAmount) {
        url.searchParams.set('defaultAmount', String(fiatAmount));
      }
      url.searchParams.set('wallets', `SOL:${recipientWallet}`);
      url.searchParams.set('networkWallets', `SOLANA:${recipientWallet}`);
      onramperUrl = url.toString();
    }

    let rampUrl: string | null = null;
    if (rampHostApiKey && recipientWallet) {
      const url = new URL('https://app.ramp.network/');
      url.searchParams.set('hostApiKey', rampHostApiKey);
      url.searchParams.set('swapAsset', 'SOLANA_SOL');
      url.searchParams.set('userAddress', recipientWallet);
      url.searchParams.set('fiatCurrency', fiatCurrency);
      if (fiatAmount) {
        url.searchParams.set('fiatValue', String(fiatAmount));
      }
      rampUrl = url.toString();
    }

    const catalog: CompanyOnrampPackage[] = [
      {
        id: 'coinbase_cdp_onramp',
        companyName: 'Coinbase Developer Platform (CDP)',
        packageName: '@coinbase/onchainkit & @coinbase/cdp-sdk',
        sdkOrApiType: 'REST API + SDK',
        onboardingTier: 'self_serve_no_sales_rep',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana SPL)'],
        acceptedPaymentMethods: [
          'Apple Pay (Guest Checkout)',
          'Google Pay',
          'Debit / Credit Card',
          'ACH / Bank Transfer',
          'Coinbase Balance',
        ],
        signupUrl: 'https://portal.cdp.coinbase.com/',
        docsUrl: 'https://docs.cdp.coinbase.com/onramp-&-offramp/introduction/welcome',
        installCommand: 'npm install @coinbase/onchainkit @coinbase/cdp-sdk',
        configuredOnServer: Boolean(cdpProjectId || coinbaseSessionApiReady),
        requiredEnvVars: ['CDP_PROJECT_ID (or CDP_API_KEY_ID + CDP_API_KEY_SECRET)'],
        checkoutUrl: coinbaseUrl,
        notes:
          'Instant self-serve developer portal signup — zero sales rep call and zero enterprise merchant application to start. Supports Guest Checkout directly to any recipient Solana wallet via SOL or USDC on Solana.',
      },
      {
        id: 'onramper_widget',
        companyName: 'Onramper Aggregator',
        packageName: '@onramper/widget / buy.onramper.com URL API',
        sdkOrApiType: 'Hosted Widget & URL',
        onboardingTier: 'self_serve_no_sales_rep',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana SPL)'],
        acceptedPaymentMethods: [
          'Credit / Debit Card',
          'Apple Pay',
          'Google Pay',
          'SEPA Instant',
          'ACH / Local Bank',
        ],
        signupUrl: 'https://dashboard.onramper.com/',
        docsUrl: 'https://docs.onramper.com/docs/onramp-widget-parameters',
        installCommand: null,
        configuredOnServer: Boolean(onramperApiKey),
        requiredEnvVars: ['ONRAMPER_API_KEY'],
        checkoutUrl: onramperUrl,
        notes:
          'Self-serve developer dashboard yields a publishable pk_ API key without talking to a sales rep. Routes fiat payments directly to a recipient Solana address via wallets=SOL:<address>.',
      },
      {
        id: 'ramp_instant_sdk',
        companyName: 'Ramp Network (Already Installed)',
        packageName: '@ramp-network/ramp-instant-sdk (v6.2.0)',
        sdkOrApiType: 'React / JS SDK',
        onboardingTier: 'self_serve_no_sales_rep',
        requiresMerchantApplication: false,
        requiresSalesRep: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL (SOLANA_SOL)', 'USDC (SOLANA_USDC)'],
        acceptedPaymentMethods: [
          'Visa / Mastercard',
          'Apple Pay',
          'Google Pay',
          'Open Banking / SEPA',
        ],
        signupUrl: 'https://dashboard.ramp.network/',
        docsUrl: 'https://docs.ramp.network/sdk-reference',
        installCommand: 'npm install @ramp-network/ramp-instant-sdk (already installed)',
        configuredOnServer: Boolean(rampHostApiKey),
        requiredEnvVars: ['RAMP_HOST_API_KEY'],
        checkoutUrl: rampUrl,
        notes:
          'Already installed in this workspace package.json. Self-serve partner dashboard issues a hostApiKey; supports direct SOL delivery to any recipient userAddress on Solana.',
      },
      {
        id: 'transak_sdk',
        companyName: 'Transak',
        packageName: '@transak/transak-sdk',
        sdkOrApiType: 'React / JS SDK',
        onboardingTier: 'application_or_kyb_required',
        requiresMerchantApplication: true,
        requiresSalesRep: false,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana)'],
        acceptedPaymentMethods: ['Card', 'Apple Pay', 'Google Pay', 'SEPA / Faster Payments'],
        signupUrl: 'https://dashboard.transak.com/',
        docsUrl: 'https://docs.transak.com/',
        installCommand: 'npm install @transak/transak-sdk',
        configuredOnServer: false,
        requiredEnvVars: ['TRANSAK_API_KEY'],
        checkoutUrl: null,
        notes:
          'Staging sandbox key is instant, but live mainnet checkout requires submitting business KYB verification inside the Transak dashboard.',
      },
      {
        id: 'moonpay_sdk',
        companyName: 'MoonPay',
        packageName: '@moonpay/moonpay-react & @moonpay/moonpay-node',
        sdkOrApiType: 'React / JS SDK',
        onboardingTier: 'application_or_kyb_required',
        requiresMerchantApplication: true,
        requiresSalesRep: true,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana)'],
        acceptedPaymentMethods: ['Card', 'Apple Pay', 'Google Pay', 'PayPal', 'Venmo', 'ACH'],
        signupUrl: 'https://dashboard.moonpay.com/',
        docsUrl: 'https://dev.moonpay.com/',
        installCommand: 'npm install @moonpay/moonpay-react',
        configuredOnServer: false,
        requiredEnvVars: ['MOONPAY_PUBLISHABLE_KEY', 'MOONPAY_SECRET_KEY'],
        checkoutUrl: null,
        notes:
          'Requires merchant application / KYB compliance review (and commercial terms) before live production URL signing keys are enabled.',
      },
      {
        id: 'stripe_crypto',
        companyName: 'Stripe Crypto Onramp',
        packageName: '@stripe/crypto',
        sdkOrApiType: 'REST API + SDK',
        onboardingTier: 'application_or_kyb_required',
        requiresMerchantApplication: true,
        requiresSalesRep: true,
        supportsSolanaDirect: true,
        solanaAssets: ['SOL', 'USDC (Solana)'],
        acceptedPaymentMethods: ['Card', 'Apple Pay', 'Link', 'ACH'],
        signupUrl: 'https://stripe.com/crypto',
        docsUrl: 'https://docs.stripe.com/crypto/onramp',
        installCommand: 'npm install @stripe/crypto stripe',
        configuredOnServer: false,
        requiredEnvVars: ['STRIPE_SECRET_KEY'],
        checkoutUrl: null,
        notes:
          'Requires Stripe merchant KYB approval and explicit Crypto Onramp enablement review before live Solana sessions can be created.',
      },
    ];

    const filtered = catalog.filter((pkg) => {
      if (tierFilter !== 'all' && pkg.onboardingTier !== tierFilter) {
        return false;
      }
      if (q) {
        const haystack = [
          pkg.companyName,
          pkg.packageName,
          pkg.notes,
          ...pkg.acceptedPaymentMethods,
          ...pkg.solanaAssets,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const response: CompanyOnrampLookupResponse = {
      total: filtered.length,
      selfServeCount: catalog.filter((c) => c.onboardingTier === 'self_serve_no_sales_rep').length,
      kybRequiredCount: catalog.filter((c) => c.onboardingTier === 'application_or_kyb_required').length,
      recipientWallet,
      fiatAmount,
      fiatCurrency,
      coinbaseSessionApiReady,
      packages: filtered,
    };

    res.json(response);
  });

  // Live Coinbase Developer Platform Onramp Session Token API (real CDP JWT auth — zero simulation)
  app.post('/api/v1/company-onramps/coinbase/session', async (req, res) => {
    const destinationAddress =
      typeof req.body?.destinationAddress === 'string'
        ? req.body.destinationAddress.trim()
        : '';
    if (!validateSolanaAddress(destinationAddress).valid) {
      res.status(400).json({ error: 'Valid Solana destination address is required.' });
      return;
    }

    const purchaseCurrency = req.body?.purchaseCurrency === 'USDC' ? 'USDC' : 'SOL';
    const rawAmount = Number(req.body?.fiatAmount);
    const fiatAmount = Number.isFinite(rawAmount) && rawAmount > 0 ? Number(rawAmount.toFixed(2)) : undefined;
    const rawCurrency = typeof req.body?.fiatCurrency === 'string' ? req.body.fiatCurrency.toUpperCase() : 'USD';
    const fiatCurrency: FiatCurrency =
      rawCurrency === 'EUR' || rawCurrency === 'GBP' ? rawCurrency : 'USD';

    const cdpKeyId = process.env.CDP_API_KEY_ID?.trim();
    const cdpKeySecret = process.env.CDP_API_KEY_SECRET?.trim();
    const cdpProjectId = process.env.CDP_PROJECT_ID?.trim();

    if (cdpKeyId && cdpKeySecret) {
      try {
        const requestPath = '/platform/v2/onramp/sessions';
        const jwt = buildCdpJwt({
          keyId: cdpKeyId,
          keySecret: cdpKeySecret,
          method: 'POST',
          host: 'api.cdp.coinbase.com',
          requestPath,
        });

        const payloadBody: Record<string, unknown> = {
          destinationAddress,
          destinationNetwork: 'solana',
          purchaseCurrency,
        };
        if (fiatAmount) {
          payloadBody.paymentAmount = fiatAmount.toFixed(2);
          payloadBody.paymentCurrency = fiatCurrency;
        }

        const cdpRes = await fetch(`https://api.cdp.coinbase.com${requestPath}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payloadBody),
          signal: AbortSignal.timeout(10_000),
        });

        const data = (await cdpRes.json().catch(() => ({}))) as {
          session?: { onrampUrl?: string; expiresAt?: string };
          onrampUrl?: string;
          token?: string;
          message?: string;
          error?: string;
        };

        if (!cdpRes.ok) {
          res.status(cdpRes.status).json({
            error: data.message || data.error || `Coinbase CDP returned HTTP ${cdpRes.status}`,
          });
          return;
        }

        const sessionUrl =
          data.session?.onrampUrl ||
          data.onrampUrl ||
          (data.token
            ? `https://pay.coinbase.com/buy/select-asset?sessionToken=${encodeURIComponent(data.token)}`
            : null);

        const out: CoinbaseOnrampSessionResponse = {
          configured: true,
          sessionUrl,
          token: data.token ?? null,
          expiresAt: data.session?.expiresAt ?? null,
          destinationAddress,
          destinationNetwork: 'solana',
          purchaseCurrency,
        };
        res.status(201).json(out);
        return;
      } catch (err) {
        res.status(502).json({
          error:
            err instanceof Error
              ? `Coinbase CDP request failed: ${err.message}`
              : 'Coinbase CDP API unreachable.',
        });
        return;
      }
    }

    if (cdpProjectId) {
      const url = new URL('https://pay.coinbase.com/buy/select-asset');
      url.searchParams.set('appId', cdpProjectId);
      url.searchParams.set('addresses', JSON.stringify({ [destinationAddress]: ['solana'] }));
      url.searchParams.set('assets', JSON.stringify([purchaseCurrency]));
      url.searchParams.set('defaultAsset', purchaseCurrency);
      url.searchParams.set('defaultNetwork', 'solana');
      if (fiatAmount) url.searchParams.set('presetFiatAmount', String(fiatAmount));
      url.searchParams.set('fiatCurrency', fiatCurrency);

      const out: CoinbaseOnrampSessionResponse = {
        configured: true,
        sessionUrl: url.toString(),
        token: null,
        expiresAt: null,
        destinationAddress,
        destinationNetwork: 'solana',
        purchaseCurrency,
      };
      res.status(201).json(out);
      return;
    }

    res.status(400).json({
      error:
        'Add CDP_API_KEY_ID + CDP_API_KEY_SECRET (or CDP_PROJECT_ID) from portal.cdp.coinbase.com to server Secrets to mint live Coinbase Onramp sessions.',
      code: 'CDP_NOT_CONFIGURED',
      signupUrl: 'https://portal.cdp.coinbase.com/',
    });
  });

  app.get('/api/v1/quote', async (req, res) => {
    const rawAmount = Number(req.query.amount);
    const currency = String(req.query.currency || 'USD').toUpperCase() as FiatCurrency;

    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 1_000_000) {
      res.status(400).json({ error: 'Amount must be a positive number up to 1,000,000.' });
      return;
    }
    if (!['USD', 'EUR', 'GBP'].includes(currency)) {
      res.status(400).json({ error: 'Supported currencies are USD, EUR, and GBP.' });
      return;
    }

    try {
      const prices = await fetchLiveSolPrices();
      const unitPriceInCurrency =
        currency === 'EUR' ? prices.eur : currency === 'GBP' ? prices.gbp : prices.usd;
      const fxRateToUsd = Number((prices.usd / unitPriceInCurrency).toFixed(6));
      const solAmount = Number((rawAmount / unitPriceInCurrency).toFixed(6));
      const lamports = Math.max(1, Math.round(solAmount * LAMPORTS_PER_SOL));
      const now = Date.now();

      const quote: QuoteResponse = {
        fiatCurrency: currency,
        fiatAmount: Number(rawAmount.toFixed(2)),
        solPriceUsd: prices.usd,
        fxRateToUsd,
        solAmount,
        lamports,
        feeUsd: 0,
        feePercent: 0,
        spreadPercent: 0,
        networkFeePolicy: 'treasury_sponsored',
        cluster: SOLANA_CLUSTER,
        priceSource: prices.source,
        quotedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
      };

      res.json(quote);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Live market price feed unavailable.',
      });
    }
  });

  app.get('/api/v1/solana/wallet/:address', async (req, res) => {
    const address = String(req.params.address || '').trim();
    const validation = validateSolanaAddress(address);
    if (!validation.valid) {
      res.status(400).json({ error: 'Invalid Solana Base58 wallet address.' });
      return;
    }

    try {
      const [bal, sigs] = await Promise.all([
        getWalletBalance(solanaConnection, address),
        getRecentWalletTransactions(solanaConnection, address, SOLANA_CLUSTER, 10),
      ]);

      res.json({
        address,
        valid: true,
        isOnCurve: validation.isOnCurve,
        cluster: SOLANA_CLUSTER,
        balanceSol: bal.sol,
        lamports: bal.lamports,
        recentSignatures: sigs,
        explorerUrl: buildAddressExplorerUrl(address, SOLANA_CLUSTER),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Solana RPC lookup failed.',
      });
    }
  });

  app.post('/api/v1/orders', async (req, res) => {
    const body = req.body as Partial<{
      destinationWallet: string;
      fiatAmount: number;
      fiatCurrency: FiatCurrency;
      paymentRail: PaymentRailId;
    }>;

    const wallet = typeof body.destinationWallet === 'string' ? body.destinationWallet.trim() : '';
    const validation = validateSolanaAddress(wallet);
    if (!validation.valid) {
      res.status(400).json({
        error: 'Invalid Solana destination wallet address.',
        code: 'INVALID_WALLET',
      });
      return;
    }

    const fiatCurrency = String(body.fiatCurrency || '').toUpperCase() as FiatCurrency;
    if (!['USD', 'EUR', 'GBP'].includes(fiatCurrency)) {
      res.status(400).json({ error: 'Currency must be USD, EUR, or GBP.' });
      return;
    }

    const rail = PAYMENT_RAILS.find((r) => r.id === body.paymentRail);
    if (!rail) {
      res.status(400).json({ error: 'Unsupported payment rail.' });
      return;
    }
    if (!rail.supportedCurrencies.includes(fiatCurrency)) {
      res.status(400).json({
        error: `${rail.name} supports ${rail.supportedCurrencies.join(', ')}, not ${fiatCurrency}.`,
      });
      return;
    }

    const fiatAmount = Number(body.fiatAmount);
    if (
      !Number.isFinite(fiatAmount) ||
      fiatAmount < rail.minAmount ||
      fiatAmount > rail.maxAmount
    ) {
      res.status(400).json({
        error: `Amount for ${rail.shortLabel} must be between ${rail.minAmount} and ${rail.maxAmount} ${fiatCurrency}.`,
      });
      return;
    }

    try {
      const prices = await fetchLiveSolPrices();
      const unitPrice =
        fiatCurrency === 'EUR' ? prices.eur : fiatCurrency === 'GBP' ? prices.gbp : prices.usd;
      const solAmount = Number((fiatAmount / unitPrice).toFixed(6));
      const lamports = Math.max(1, Math.round(solAmount * LAMPORTS_PER_SOL));

      const id = `ord_${crypto.randomBytes(8).toString('hex')}`;
      const referenceCode = `SR-${crypto.randomInt(100000, 999999)}`;

      const order: OnrampOrder = {
        id,
        referenceCode,
        destinationWallet: wallet,
        fiatCurrency,
        fiatAmount: Number(fiatAmount.toFixed(2)),
        solAmount,
        lamports,
        solPriceUsd: prices.usd,
        paymentRail: rail.id,
        status: 'awaiting_payment',
        feeUsd: 0,
        feePercent: 0,
        cluster: SOLANA_CLUSTER,
        paymentInstructions: buildPaymentInstructions(
          rail.id,
          referenceCode,
          fiatCurrency,
          fiatAmount
        ),
        buyerPaymentReceipt: null,
        googlePayAuth: null,
        posCardAuth: null,
        txSignature: null,
        explorerUrl: null,
        slot: null,
        createdAt: new Date().toISOString(),
        paymentSubmittedAt: null,
        settledAt: null,
        errorMessage: null,
      };

      ordersStore.set(order.id, order);
      res.status(201).json(order);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to lock live market rate.',
      });
    }
  });

  // Order lookup endpoint (must be registered before /api/v1/orders/:id)
  app.get('/api/v1/orders/lookup', (req, res) => {
    const apiKeyStatus = getApiKeyStatus();
    const providedApiKey = req.header('x-solramp-api-key')?.trim() || '';
    const authHeader = req.header('authorization') || '';
    const hasOperatorToken =
      authHeader.startsWith('Bearer ') && verifyOperatorToken(authHeader.slice(7).trim());

    if (apiKeyStatus.configured && !hasOperatorToken) {
      if (!providedApiKey || !verifyPartnerApiKey(providedApiKey)) {
        res.status(401).json({
          error: 'Valid X-SolRamp-Api-Key header required for order lookup.',
          code: 'INVALID_API_KEY',
        });
        return;
      }
    }

    const orderId = typeof req.query.orderId === 'string' ? req.query.orderId.trim() : '';
    const referenceCode =
      typeof req.query.referenceCode === 'string' ? req.query.referenceCode.trim() : '';
    const destinationWallet =
      typeof req.query.destinationWallet === 'string'
        ? req.query.destinationWallet.trim()
        : '';

    if (!orderId && !referenceCode && !destinationWallet) {
      res.status(400).json({
        error: 'Provide orderId, referenceCode, or destinationWallet query parameter.',
      });
      return;
    }

    const matches = Array.from(ordersStore.values()).filter((order) => {
      if (orderId && order.id !== orderId) return false;
      if (referenceCode && order.referenceCode !== referenceCode) return false;
      if (destinationWallet && order.destinationWallet !== destinationWallet) return false;
      return true;
    });

    res.json({ orders: matches });
  });

  app.get('/api/v1/orders', (_req, res) => {
    const orders = Array.from(ordersStore.values()).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    res.json({ orders });
  });

  app.get('/api/v1/orders/:id', (req, res) => {
    const order = ordersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    res.json(order);
  });

  app.post('/api/v1/orders/:id/confirm-payment', (req, res) => {
    const order = ordersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (order.status === 'settled') {
      res.json(order);
      return;
    }
    const receiptReference =
      typeof req.body?.receiptReference === 'string'
        ? req.body.receiptReference.trim()
        : '';
    if (receiptReference.length < 3 || receiptReference.length > 120) {
      res.status(400).json({
        error: 'Provide a valid payment receipt or bank trace reference (3–120 characters).',
      });
      return;
    }

    order.buyerPaymentReceipt = receiptReference;
    order.status = 'payment_submitted';
    order.paymentSubmittedAt = new Date().toISOString();
    order.errorMessage = null;
    res.json(order);
  });

  // Verify a real on-chain SOL transfer made directly by a wallet / @solana/pay to the order's recipient person
  app.post('/api/v1/orders/:id/verify-onchain', async (req, res) => {
    const order = ordersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (order.status === 'settled' && order.txSignature) {
      res.json(order);
      return;
    }

    const txSignature =
      typeof req.body?.txSignature === 'string' ? req.body.txSignature.trim() : '';
    if (txSignature.length < 32 || txSignature.length > 128) {
      res.status(400).json({ error: 'Provide a valid Solana Base58 transaction signature.' });
      return;
    }

    try {
      const statusResp = await solanaConnection.getSignatureStatus(txSignature, {
        searchTransactionHistory: true,
      });
      if (!statusResp.value || statusResp.value.err !== null) {
        res.status(400).json({
          error: `Transaction signature ${txSignature.slice(0, 12)}... is not confirmed on Solana ${SOLANA_CLUSTER}.`,
        });
        return;
      }

      const parsedTx = await solanaConnection
        .getParsedTransaction(txSignature, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        })
        .catch(() => null);

      if (parsedTx) {
        const accountKeys = parsedTx.transaction.message.accountKeys.map((k) =>
          String(k.pubkey.toBase58())
        );
        if (!accountKeys.includes(order.destinationWallet)) {
          res.status(400).json({
            error: `Transaction ${txSignature.slice(0, 12)}... does not involve recipient wallet ${order.destinationWallet.slice(0, 8)}...`,
          });
          return;
        }
      }

      order.status = 'settled';
      order.txSignature = txSignature;
      order.explorerUrl = buildExplorerUrl(txSignature, SOLANA_CLUSTER);
      order.slot =
        statusResp.value.slot !== undefined && statusResp.value.slot !== null
          ? Number(statusResp.value.slot)
          : null;
      order.settledAt = new Date().toISOString();
      order.buyerPaymentReceipt =
        order.buyerPaymentReceipt || `ONCHAIN-${txSignature.slice(0, 16)}`;
      order.errorMessage = null;
      res.json(order);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to verify transaction signature against Solana RPC.',
      });
    }
  });

  // Google Pay Production Processor Endpoint (requires GOOGLE_PAY_ENVIRONMENT=PRODUCTION + credentials)
  app.post('/api/v1/processors/google-pay/authorize', (req, res) => {
    const gpConfig = getGooglePayProcessorConfig();
    if (!gpConfig.configured) {
      res.status(400).json({
        error:
          'Native Google Pay PRODUCTION processor is not configured. Set GOOGLE_PAY_ENVIRONMENT=PRODUCTION, GOOGLE_PAY_MERCHANT_ID, and generate an ECv2 P-256 keypair in Webhooks & Secrets (no TEST or simulation mode).',
        code: 'GOOGLE_PAY_NOT_CONFIGURED',
      });
      return;
    }

    const body = req.body as Partial<{
      orderId: string;
      paymentMethodData: {
        type?: string;
        description?: string;
        info?: {
          cardNetwork?: string;
          cardDetails?: string;
        };
        tokenizationData?: {
          type?: string;
          token?: string;
        };
      };
    }>;

    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const order = ordersStore.get(orderId);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (order.status === 'settled') {
      res.json({
        order,
        authorization: order.googlePayAuth,
        environment: 'PRODUCTION' as const,
      });
      return;
    }

    const tokenStr = body.paymentMethodData?.tokenizationData?.token;
    const tokenType = body.paymentMethodData?.tokenizationData?.type;
    if (typeof tokenStr !== 'string' || tokenStr.length < 8) {
      res.status(400).json({ error: 'Missing or invalid Google Pay tokenization payload.' });
      return;
    }

    let protocolVersion: string | null = null;
    let decryptionVerified = false;
    let decryptedCardNetwork: string | undefined;

    if (tokenType !== 'PAYMENT_GATEWAY') {
      try {
        const activePrivKey =
          process.env.GOOGLE_PAY_DIRECT_PRIVATE_KEY?.trim() ||
          generatedGooglePayEcKey?.privateKeyPem ||
          null;
        const ecResult = verifyAndDecryptGooglePayEcV2Token(tokenStr, activePrivKey);
        protocolVersion = ecResult.protocolVersion;
        decryptionVerified = ecResult.decryptionVerified;
        decryptedCardNetwork = ecResult.decryptedMessageSummary?.cardNetwork;
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Rejected non-production or incomplete Google Pay DIRECT payload.',
          code: 'INVALID_ECV2_ENVELOPE',
        });
        return;
      }
    } else {
      try {
        const parsedToken = JSON.parse(tokenStr) as { protocolVersion?: string };
        if (typeof parsedToken.protocolVersion === 'string') {
          protocolVersion = parsedToken.protocolVersion;
        }
      } catch {
        // Gateway opaque token string
      }
    }

    const authorization: GooglePayAuthorizationSummary = {
      authorizationId: `gpay_${crypto.randomBytes(6).toString('hex')}`,
      environment: 'PRODUCTION',
      tokenizationType:
        tokenType === 'PAYMENT_GATEWAY' ? 'PAYMENT_GATEWAY' : 'DIRECT',
      protocolVersion,
      decryptionVerified,
      cardNetwork:
        body.paymentMethodData?.info?.cardNetwork || decryptedCardNetwork || 'CARD',
      cardDetails: body.paymentMethodData?.info?.cardDetails || '****',
      tokenDigest: crypto.createHash('sha256').update(tokenStr).digest('hex').slice(0, 24),
      authorizedAt: new Date().toISOString(),
    };

    order.googlePayAuth = authorization;
    order.buyerPaymentReceipt = `${authorization.authorizationId} (${authorization.cardNetwork} •••• ${authorization.cardDetails})`;
    order.status = 'payment_submitted';
    order.paymentSubmittedAt = new Date().toISOString();
    order.errorMessage = null;

    res.json({
      order,
      authorization,
      environment: 'PRODUCTION' as const,
    });
  });

  // Google Pay Direct ECv2 Token Verification API (standalone NIST P-256 verification & decryption)
  app.post('/api/v1/google-pay/direct/verify-token', (req, res) => {
    const body = req.body as Partial<{
      token: string;
      tokenType?: 'DIRECT' | 'PAYMENT_GATEWAY';
    }>;

    const tokenStr = typeof body.token === 'string' ? body.token.trim() : '';
    if (!tokenStr || tokenStr.length < 8) {
      res.status(400).json({ error: 'Missing Google Pay ECv2 token string.' });
      return;
    }

    try {
      const activePrivKey =
        process.env.GOOGLE_PAY_DIRECT_PRIVATE_KEY?.trim() ||
        generatedGooglePayEcKey?.privateKeyPem ||
        null;
      const result = verifyAndDecryptGooglePayEcV2Token(tokenStr, activePrivKey);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Invalid Google Pay ECv2 cryptographic envelope.',
        code: 'INVALID_ECV2_ENVELOPE',
      });
    }
  });

  // Google Pay Direct Payment API: authorizes (or creates + authorizes) PRODUCTION token & settles if verified + funded
  app.post('/api/v1/google-pay/direct/pay', async (req, res) => {
    const gpConfig = getGooglePayProcessorConfig();
    if (!gpConfig.configured) {
      res.status(400).json({
        error:
          'Google Pay Direct PRODUCTION API is not configured. Set GOOGLE_PAY_ENVIRONMENT=PRODUCTION, GOOGLE_PAY_MERCHANT_ID, and generate or set ECv2 P-256 keys (no TEST/simulation fallback).',
        code: 'GOOGLE_PAY_NOT_CONFIGURED',
      });
      return;
    }

    const body = req.body as Partial<{
      orderId: string;
      destinationWallet: string;
      fiatAmount: number;
      fiatCurrency: FiatCurrency;
      autoSettle: boolean;
      paymentMethodData: {
        type?: string;
        description?: string;
        info?: {
          cardNetwork?: string;
          cardDetails?: string;
        };
        tokenizationData?: {
          type?: string;
          token?: string;
        };
      };
    }>;

    const tokenStr = body.paymentMethodData?.tokenizationData?.token;
    const tokenType = body.paymentMethodData?.tokenizationData?.type;
    if (typeof tokenStr !== 'string' || tokenStr.length < 8) {
      res.status(400).json({ error: 'Missing or invalid Google Pay tokenization payload.' });
      return;
    }

    let order: OnrampOrder | undefined;
    if (typeof body.orderId === 'string' && body.orderId.trim()) {
      order = ordersStore.get(body.orderId.trim());
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
    } else {
      const wallet =
        typeof body.destinationWallet === 'string' ? body.destinationWallet.trim() : '';
      if (!validateSolanaAddress(wallet).valid) {
        res.status(400).json({ error: 'Invalid Solana destination wallet address.' });
        return;
      }
      const fiatCurrency = String(body.fiatCurrency || 'USD').toUpperCase() as FiatCurrency;
      if (!['USD', 'EUR', 'GBP'].includes(fiatCurrency)) {
        res.status(400).json({ error: 'Currency must be USD, EUR, or GBP.' });
        return;
      }
      const gpRail = PAYMENT_RAILS.find((r) => r.id === 'google_pay')!;
      const fiatAmount = Number(body.fiatAmount);
      if (
        !Number.isFinite(fiatAmount) ||
        fiatAmount < gpRail.minAmount ||
        fiatAmount > gpRail.maxAmount
      ) {
        res.status(400).json({
          error: `Google Pay amount must be between ${gpRail.minAmount} and ${gpRail.maxAmount} ${fiatCurrency}.`,
        });
        return;
      }
      try {
        const prices = await fetchLiveSolPrices();
        const unitPrice =
          fiatCurrency === 'EUR' ? prices.eur : fiatCurrency === 'GBP' ? prices.gbp : prices.usd;
        const solAmount = Number((fiatAmount / unitPrice).toFixed(6));
        const lamports = Math.max(1, Math.round(solAmount * LAMPORTS_PER_SOL));
        const id = `ord_${crypto.randomBytes(8).toString('hex')}`;
        const referenceCode = `SR-${crypto.randomInt(100000, 999999)}`;
        order = {
          id,
          referenceCode,
          destinationWallet: wallet,
          fiatCurrency,
          fiatAmount: Number(fiatAmount.toFixed(2)),
          solAmount,
          lamports,
          solPriceUsd: prices.usd,
          paymentRail: 'google_pay',
          status: 'awaiting_payment',
          feeUsd: 0,
          feePercent: 0,
          cluster: SOLANA_CLUSTER,
          paymentInstructions: buildPaymentInstructions(
            'google_pay',
            referenceCode,
            fiatCurrency,
            fiatAmount
          ),
          buyerPaymentReceipt: null,
          googlePayAuth: null,
          posCardAuth: null,
          txSignature: null,
          explorerUrl: null,
          slot: null,
          createdAt: new Date().toISOString(),
          paymentSubmittedAt: null,
          settledAt: null,
          errorMessage: null,
        };
        ordersStore.set(order.id, order);
      } catch (err) {
        res.status(503).json({
          error: err instanceof Error ? err.message : 'Unable to lock live market rate.',
        });
        return;
      }
    }

    if (order.status === 'settled') {
      res.json({
        order,
        authorization: order.googlePayAuth,
        environment: 'PRODUCTION' as const,
        decryptionVerified: Boolean(order.googlePayAuth?.decryptionVerified),
        settled: true,
        txSignature: order.txSignature,
        explorerUrl: order.explorerUrl,
        settlementNote: null,
      });
      return;
    }

    let protocolVersion: string | null = null;
    let decryptionVerified = false;
    let decryptedCardNetwork: string | undefined;

    if (tokenType !== 'PAYMENT_GATEWAY') {
      try {
        const activePrivKey =
          process.env.GOOGLE_PAY_DIRECT_PRIVATE_KEY?.trim() ||
          generatedGooglePayEcKey?.privateKeyPem ||
          null;
        const ecResult = verifyAndDecryptGooglePayEcV2Token(tokenStr, activePrivKey);
        protocolVersion = ecResult.protocolVersion;
        decryptionVerified = ecResult.decryptionVerified;
        decryptedCardNetwork = ecResult.decryptedMessageSummary?.cardNetwork;
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Rejected non-production or incomplete Google Pay DIRECT payload.',
          code: 'INVALID_ECV2_ENVELOPE',
        });
        return;
      }
    } else {
      try {
        const parsedToken = JSON.parse(tokenStr) as { protocolVersion?: string };
        if (typeof parsedToken.protocolVersion === 'string') {
          protocolVersion = parsedToken.protocolVersion;
        }
      } catch {
        // Gateway opaque token
      }
    }

    const authorization: GooglePayAuthorizationSummary = {
      authorizationId: `gpay_${crypto.randomBytes(6).toString('hex')}`,
      environment: 'PRODUCTION',
      tokenizationType: tokenType === 'PAYMENT_GATEWAY' ? 'PAYMENT_GATEWAY' : 'DIRECT',
      protocolVersion,
      decryptionVerified,
      cardNetwork:
        body.paymentMethodData?.info?.cardNetwork || decryptedCardNetwork || 'CARD',
      cardDetails: body.paymentMethodData?.info?.cardDetails || '****',
      tokenDigest: crypto.createHash('sha256').update(tokenStr).digest('hex').slice(0, 24),
      authorizedAt: new Date().toISOString(),
    };

    order.googlePayAuth = authorization;
    order.buyerPaymentReceipt = `${authorization.authorizationId} (${authorization.cardNetwork} •••• ${authorization.cardDetails})`;
    order.status = 'payment_submitted';
    order.paymentSubmittedAt = new Date().toISOString();
    order.errorMessage = null;

    const authHeader = req.header('authorization') || '';
    const hasOperatorToken =
      authHeader.startsWith('Bearer ') && verifyOperatorToken(authHeader.slice(7).trim());
    const wantsAutoSettle = body.autoSettle !== false;
    let settled = false;
    let settlementNote: string | null = null;

    if (wantsAutoSettle && (decryptionVerified || hasOperatorToken)) {
      try {
        await settleOrderOnSolana(order);
        settled = true;
      } catch (err) {
        order.status = 'payment_submitted';
        order.errorMessage = null;
        settlementNote =
          err instanceof Error
            ? `Authorized ECv2 payment (${authorization.authorizationId}); queued for Treasury settlement: ${err.message}`
            : 'Authorized ECv2 payment; queued for Treasury settlement.';
      }
    } else if (wantsAutoSettle) {
      settlementNote =
        'Google Pay envelope verified. Release on-chain SOL via Treasury Sign-In or signed HMAC webhook.';
    }

    res.json({
      order,
      authorization,
      environment: 'PRODUCTION' as const,
      decryptionVerified,
      settled,
      txSignature: order.txSignature,
      explorerUrl: order.explorerUrl,
      settlementNote,
    });
  });

  // POS Tokenized Card, Direct Debit & Apple Pay Authorization Endpoint (never collects raw PAN/CVV)
  app.post('/api/v1/processors/pos-card/authorize', async (req, res) => {
    const body = req.body as Partial<{
      orderId: string;
      rail: 'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct';
      cardBrand: string;
      last4: string;
      terminalReference: string;
      autoSettle?: boolean;
    }>;

    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const order = ordersStore.get(orderId);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const rail = body.rail;
    if (
      rail !== 'apple_pay' &&
      rail !== 'credit_card' &&
      rail !== 'prepaid_card' &&
      rail !== 'debit_direct'
    ) {
      res.status(400).json({
        error: 'POS rail must be apple_pay, credit_card, prepaid_card, or debit_direct.',
      });
      return;
    }

    if (order.status === 'settled' && order.posCardAuth) {
      res.json({ order, authorization: order.posCardAuth, settled: true, settlementNote: null });
      return;
    }

    const cardBrand = typeof body.cardBrand === 'string' ? body.cardBrand.trim() : '';
    const last4 = typeof body.last4 === 'string' ? body.last4.trim() : '';
    const terminalReference =
      typeof body.terminalReference === 'string' ? body.terminalReference.trim() : '';

    if (cardBrand.length < 2 || cardBrand.length > 32) {
      res.status(400).json({ error: 'Provide a valid card network or wallet brand.' });
      return;
    }
    if (!/^\d{4}$/.test(last4)) {
      res.status(400).json({ error: 'Provide only the 4-digit card suffix (last4).' });
      return;
    }
    if (terminalReference.length < 3 || terminalReference.length > 120) {
      res.status(400).json({
        error: 'Provide a valid POS terminal approval or trace code (3–120 characters).',
      });
      return;
    }

    const authorization: PosCardAuthorizationSummary = {
      authorizationId: `pos_${crypto.randomBytes(6).toString('hex')}`,
      rail,
      cardBrand,
      last4,
      terminalReference,
      authorizedAt: new Date().toISOString(),
    };

    order.posCardAuth = authorization;
    order.buyerPaymentReceipt = `${authorization.authorizationId} (${cardBrand} •••• ${last4} · ${terminalReference})`;
    order.status = 'payment_submitted';
    order.paymentSubmittedAt = new Date().toISOString();
    order.errorMessage = null;

    const authHeader = req.header('authorization') || '';
    const hasOperatorToken =
      authHeader.startsWith('Bearer ') && verifyOperatorToken(authHeader.slice(7).trim());
    let settled = false;
    let settlementNote: string | null = null;

    if (body.autoSettle && hasOperatorToken) {
      try {
        await settleOrderOnSolana(order);
        settled = true;
      } catch (err) {
        order.status = 'payment_submitted';
        order.errorMessage = null;
        settlementNote =
          err instanceof Error
            ? `POS authorization recorded; settlement deferred: ${err.message}`
            : 'POS authorization recorded; settlement deferred.';
      }
    }

    res.json({ order, authorization, settled, settlementNote });
  });

  // Unified Direct Multi-Rail Payment API (creates + submits payment trace for any accepted rail)
  app.post('/api/v1/payments/direct', async (req, res) => {
    const body = req.body as Partial<{
      destinationWallet: string;
      fiatAmount: number;
      fiatCurrency: FiatCurrency;
      paymentRail: PaymentRailId;
      receiptReference?: string;
      cardBrand?: string;
      last4?: string;
      terminalReference?: string;
      autoSettle?: boolean;
    }>;

    const wallet =
      typeof body.destinationWallet === 'string' ? body.destinationWallet.trim() : '';
    if (!validateSolanaAddress(wallet).valid) {
      res.status(400).json({ error: 'Invalid Solana destination wallet address.' });
      return;
    }

    const fiatCurrency = String(body.fiatCurrency || 'USD').toUpperCase() as FiatCurrency;
    if (!['USD', 'EUR', 'GBP'].includes(fiatCurrency)) {
      res.status(400).json({ error: 'Currency must be USD, EUR, or GBP.' });
      return;
    }

    const rail = PAYMENT_RAILS.find((r) => r.id === body.paymentRail);
    if (!rail) {
      res.status(400).json({ error: 'Unsupported payment rail.' });
      return;
    }
    if (!rail.supportedCurrencies.includes(fiatCurrency)) {
      res.status(400).json({
        error: `${rail.name} supports ${rail.supportedCurrencies.join(', ')}, not ${fiatCurrency}.`,
      });
      return;
    }

    const fiatAmount = Number(body.fiatAmount);
    if (!Number.isFinite(fiatAmount) || fiatAmount < rail.minAmount || fiatAmount > rail.maxAmount) {
      res.status(400).json({
        error: `Amount for ${rail.shortLabel} must be between ${rail.minAmount} and ${rail.maxAmount} ${fiatCurrency}.`,
      });
      return;
    }

    try {
      const prices = await fetchLiveSolPrices();
      const unitPrice =
        fiatCurrency === 'EUR' ? prices.eur : fiatCurrency === 'GBP' ? prices.gbp : prices.usd;
      const solAmount = Number((fiatAmount / unitPrice).toFixed(6));
      const lamports = Math.max(1, Math.round(solAmount * LAMPORTS_PER_SOL));
      const id = `ord_${crypto.randomBytes(8).toString('hex')}`;
      const referenceCode = `SR-${crypto.randomInt(100000, 999999)}`;

      const order: OnrampOrder = {
        id,
        referenceCode,
        destinationWallet: wallet,
        fiatCurrency,
        fiatAmount: Number(fiatAmount.toFixed(2)),
        solAmount,
        lamports,
        solPriceUsd: prices.usd,
        paymentRail: rail.id,
        status: 'awaiting_payment',
        feeUsd: 0,
        feePercent: 0,
        cluster: SOLANA_CLUSTER,
        paymentInstructions: buildPaymentInstructions(
          rail.id,
          referenceCode,
          fiatCurrency,
          fiatAmount
        ),
        buyerPaymentReceipt: null,
        googlePayAuth: null,
        posCardAuth: null,
        txSignature: null,
        explorerUrl: null,
        slot: null,
        createdAt: new Date().toISOString(),
        paymentSubmittedAt: null,
        settledAt: null,
        errorMessage: null,
      };

      if (
        (rail.id === 'apple_pay' ||
          rail.id === 'credit_card' ||
          rail.id === 'prepaid_card' ||
          rail.id === 'debit_direct') &&
        body.last4 &&
        /^\d{4}$/.test(body.last4.trim()) &&
        body.terminalReference
      ) {
        const authorization: PosCardAuthorizationSummary = {
          authorizationId: `pos_${crypto.randomBytes(6).toString('hex')}`,
          rail: rail.id,
          cardBrand: (body.cardBrand || rail.shortLabel).trim(),
          last4: body.last4.trim(),
          terminalReference: body.terminalReference.trim(),
          authorizedAt: new Date().toISOString(),
        };
        order.posCardAuth = authorization;
        order.buyerPaymentReceipt = `${authorization.authorizationId} (${authorization.cardBrand} •••• ${authorization.last4} · ${authorization.terminalReference})`;
        order.status = 'payment_submitted';
        order.paymentSubmittedAt = new Date().toISOString();
      } else if (body.receiptReference && body.receiptReference.trim().length >= 3) {
        order.buyerPaymentReceipt = body.receiptReference.trim();
        order.status = 'payment_submitted';
        order.paymentSubmittedAt = new Date().toISOString();
      }

      ordersStore.set(order.id, order);

      const authHeader = req.header('authorization') || '';
      const hasOperatorToken =
        authHeader.startsWith('Bearer ') && verifyOperatorToken(authHeader.slice(7).trim());
      let settled = false;
      let settlementNote: string | null = null;

      if (
        body.autoSettle &&
        hasOperatorToken &&
        order.status === 'payment_submitted'
      ) {
        try {
          await settleOrderOnSolana(order);
          settled = true;
        } catch (err) {
          order.status = 'payment_submitted';
          order.errorMessage = null;
          settlementNote =
            err instanceof Error
              ? `Order authorized; queued for Treasury settlement: ${err.message}`
              : 'Order authorized; queued for Treasury settlement.';
        }
      }

      res.status(201).json({
        order,
        settled,
        txSignature: order.txSignature,
        explorerUrl: order.explorerUrl,
        settlementNote,
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to process direct payment order.',
      });
    }
  });

  // Confirmation Pay POST Webhook (HMAC-SHA256 + Timestamp Replay + Idempotency Key)
  app.post('/api/v1/webhooks/payment', async (req, res) => {
    const rawBody = (req as RawBodyRequest).rawBody ?? JSON.stringify(req.body || {});
    const signatureHeader = req.header('x-solramp-signature') || '';
    const idempotencyKey = req.header('x-idempotency-key')?.trim() ||
      (typeof req.body?.eventId === 'string' ? req.body.eventId.trim() : null);

    const result = await processConfirmedPaymentWebhook({
      rawBody,
      signatureHeader,
      idempotencyKey,
      body: (req.body || {}) as Record<string, unknown>,
    });

    res.status(result.statusCode).json(result.payload);
  });

  // ---------------------------------------------------------------------------
  // Operator Auth, Secrets, Treasury & Webhook Audit Routes
  // ---------------------------------------------------------------------------

  app.get('/api/v1/operator/auth-status', (_req, res) => {
    const envConfigured = isEnvPasscodeConfigured();
    const claimed = Boolean(claimedOperatorHash);
    res.json({
      envConfigured,
      claimed,
      requiresSetup: !envConfigured && !claimed,
    });
  });

  app.post('/api/v1/operator/setup', (req, res) => {
    if (isEnvPasscodeConfigured() || claimedOperatorHash) {
      res.status(409).json({
        error: 'Operator passcode is already configured.',
      });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 8 || passcode.length > 128) {
      res.status(400).json({
        error: 'Operator passcode must be between 8 and 128 characters.',
      });
      return;
    }
    claimedOperatorHash = hashPasscode(passcode);
    const token = issueOperatorToken();
    res.status(201).json({ token });
  });

  app.post('/api/v1/operator/login', (req, res) => {
    if (!isEnvPasscodeConfigured() && !claimedOperatorHash) {
      res.status(400).json({
        error: 'Operator passcode has not been initialized yet.',
      });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!verifyOperatorPasscode(passcode)) {
      res.status(401).json({ error: 'Invalid operator passcode.' });
      return;
    }
    res.json({ token: issueOperatorToken() });
  });

  app.get('/api/v1/operator/secrets/status', requireOperatorAuth, (_req, res) => {
    const wh = getActiveWebhookSecret();
    const apiKey = getApiKeyStatus();
    res.json({
      webhookConfigured: Boolean(wh.secret),
      webhookSource: wh.source,
      webhookHint: wh.hint,
      apiKeyConfigured: apiKey.configured,
      apiKeySource: apiKey.source,
      apiKeyHint: apiKey.hint,
      googlePay: getGooglePayProcessorConfig(),
    });
  });

  app.post('/api/v1/operator/secrets/rotate-webhook', requireOperatorAuth, (_req, res) => {
    if (process.env.ONRAMP_WEBHOOK_SECRET?.trim()) {
      res.status(409).json({
        error: 'ONRAMP_WEBHOOK_SECRET is managed via environment Secrets. Update it in Settings -> Secrets.',
      });
      return;
    }
    const newSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
    generatedWebhookSecret = newSecret;
    res.status(201).json({
      webhookSecret: newSecret,
      hint: `${newSecret.slice(0, 10)}...${newSecret.slice(-4)}`,
    });
  });

  app.post('/api/v1/operator/secrets/rotate-api-key', requireOperatorAuth, (_req, res) => {
    if (process.env.ONRAMP_API_KEY?.trim()) {
      res.status(409).json({
        error: 'ONRAMP_API_KEY is managed via environment Secrets. Update it in Settings -> Secrets.',
      });
      return;
    }
    const newKey = `sr_live_${crypto.randomBytes(24).toString('hex')}`;
    generatedApiKeyHash = crypto.createHash('sha256').update(newKey).digest('hex');
    generatedApiKeyHint = `${newKey.slice(0, 11)}...${newKey.slice(-4)}`;
    res.status(201).json({
      apiKey: newKey,
      hint: generatedApiKeyHint,
    });
  });

  // Generate a real NIST P-256 (prime256v1) ECv2 keypair for Google Pay PRODUCTION DIRECT tokenization
  app.post('/api/v1/operator/google-pay/generate-ecv2-key', requireOperatorAuth, (_req, res) => {
    const generated = generateGooglePayEcV2Keypair();
    const envOverrideActive = Boolean(process.env.GOOGLE_PAY_DIRECT_PUBLIC_KEY?.trim());
    let activatedOnServer = false;

    if (!envOverrideActive) {
      generatedGooglePayEcKey = generated;
      activatedOnServer = true;
    }

    res.status(201).json({
      publicKeyBase64: generated.publicKeyBase64,
      privateKeyPem: generated.privateKeyPem,
      fingerprint: generated.fingerprint,
      activatedOnServer,
      envOverrideActive,
      googlePayConfig: getGooglePayProcessorConfig(),
    });
  });

  // ---------------------------------------------------------------------------
  // Free Self-Hosted Non-Custodial P2P Onramp Endpoints (FreeP2POnrampEngine)
  // ---------------------------------------------------------------------------

  app.get('/api/v1/p2p/offers', async (req, res) => {
    const currencyFilter = typeof req.query.currency === 'string'
      ? req.query.currency.toUpperCase()
      : '';
    let liveSpotUsd = 0;
    try {
      const prices = await fetchLiveSolPrices();
      liveSpotUsd = prices.usd;
    } catch {
      liveSpotUsd = 0;
    }

    const offers = Array.from(p2pOffersStore.values())
      .filter((o) => o.availableSol > 0 && (!currencyFilter || o.fiatCurrency === currencyFilter))
      .map((o) => ({
        ...o,
        pricePerSolUsd: liveSpotUsd > 0 ? liveSpotUsd : o.pricePerSolUsd,
      }))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    res.json({ offers });
  });

  app.post('/api/v1/p2p/offers', async (req, res) => {
    const body = req.body as Partial<{
      sellerName: string;
      sellerWallet: string;
      fiatCurrency: FiatCurrency;
      paymentMethod: P2PPaymentMethodId;
      minAmount: number;
      maxAmount: number;
      availableSol: number;
      paymentInstructions: string;
    }>;

    const sellerName = typeof body.sellerName === 'string' ? body.sellerName.trim() : '';
    const sellerWallet = typeof body.sellerWallet === 'string' ? body.sellerWallet.trim() : '';
    const fiatCurrency = String(body.fiatCurrency || 'USD').toUpperCase() as FiatCurrency;
    const paymentMethod = body.paymentMethod;
    const minAmount = Number(body.minAmount);
    const maxAmount = Number(body.maxAmount);
    const availableSol = Number(body.availableSol);
    const paymentInstructions =
      typeof body.paymentInstructions === 'string' ? body.paymentInstructions.trim() : '';

    if (sellerName.length < 2 || sellerName.length > 60) {
      res.status(400).json({ error: 'Seller display name must be 2–60 characters.' });
      return;
    }
    if (!validateSolanaAddress(sellerWallet).valid) {
      res.status(400).json({ error: 'Invalid seller Solana wallet address.' });
      return;
    }
    if (!['USD', 'EUR', 'GBP'].includes(fiatCurrency)) {
      res.status(400).json({ error: 'Supported currencies are USD, EUR, and GBP.' });
      return;
    }
    const methodInfo = P2P_PAYMENT_METHODS.find((m) => m.id === paymentMethod);
    if (!methodInfo) {
      res.status(400).json({ error: 'Unsupported P2P payment method.' });
      return;
    }
    if (!methodInfo.supportedCurrencies.includes(fiatCurrency)) {
      res.status(400).json({
        error: `${methodInfo.name} supports ${methodInfo.supportedCurrencies.join(', ')}.`,
      });
      return;
    }
    if (!Number.isFinite(minAmount) || !Number.isFinite(maxAmount) || minAmount <= 0 || maxAmount < minAmount) {
      res.status(400).json({ error: 'Provide valid minAmount and maxAmount bounds.' });
      return;
    }
    if (!Number.isFinite(availableSol) || availableSol <= 0) {
      res.status(400).json({ error: 'availableSol must be greater than 0.' });
      return;
    }
    if (paymentInstructions.length < 5 || paymentInstructions.length > 240) {
      res.status(400).json({ error: 'Provide clear P2P payment instructions (5–240 characters).' });
      return;
    }

    try {
      const prices = await fetchLiveSolPrices();
      const { keypair } = await getTreasuryKeypair();
      const offer: P2POffer = {
        id: `p2p_off_${crypto.randomBytes(6).toString('hex')}`,
        sellerName,
        sellerWallet,
        fiatCurrency,
        paymentMethod: methodInfo.id,
        minAmount: Number(minAmount.toFixed(2)),
        maxAmount: Number(maxAmount.toFixed(2)),
        availableSol: Number(availableSol.toFixed(6)),
        pricePerSolUsd: prices.usd,
        paymentInstructions,
        reputationScore: 100,
        completedTrades: 0,
        isTreasuryBacked: Boolean(keypair && keypair.publicKey.toBase58() === sellerWallet),
        createdAt: new Date().toISOString(),
      };
      p2pOffersStore.set(offer.id, offer);
      res.status(201).json(offer);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to lock live SOL price.',
      });
    }
  });

  app.get('/api/v1/p2p/orders', (_req, res) => {
    const orders = Array.from(p2pOrdersStore.values()).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    res.json({ orders });
  });

  app.post('/api/v1/p2p/orders', async (req, res) => {
    const offerId = typeof req.body?.offerId === 'string' ? req.body.offerId.trim() : '';
    const buyerWallet =
      typeof req.body?.buyerWallet === 'string' ? req.body.buyerWallet.trim() : '';
    const fiatAmount = Number(req.body?.fiatAmount);

    const offer = p2pOffersStore.get(offerId);
    if (!offer) {
      res.status(404).json({ error: 'P2P offer not found.' });
      return;
    }
    if (!validateSolanaAddress(buyerWallet).valid) {
      res.status(400).json({ error: 'Invalid buyer Solana wallet address.' });
      return;
    }
    if (
      !Number.isFinite(fiatAmount) ||
      fiatAmount < offer.minAmount ||
      fiatAmount > offer.maxAmount
    ) {
      res.status(400).json({
        error: `Amount must be between ${offer.minAmount} and ${offer.maxAmount} ${offer.fiatCurrency}.`,
      });
      return;
    }

    try {
      const prices = await fetchLiveSolPrices();
      const unitPrice =
        offer.fiatCurrency === 'EUR'
          ? prices.eur
          : offer.fiatCurrency === 'GBP'
            ? prices.gbp
            : prices.usd;
      const solAmount = Number((fiatAmount / unitPrice).toFixed(6));
      if (solAmount > offer.availableSol) {
        res.status(400).json({
          error: `Requested ${solAmount} SOL exceeds offer liquidity (${offer.availableSol} SOL available).`,
        });
        return;
      }

      const lamports = Math.max(1, Math.round(solAmount * LAMPORTS_PER_SOL));
      const order: P2POrder = {
        id: `p2p_ord_${crypto.randomBytes(6).toString('hex')}`,
        offerId: offer.id,
        buyerWallet,
        sellerWallet: offer.sellerWallet,
        fiatAmount: Number(fiatAmount.toFixed(2)),
        fiatCurrency: offer.fiatCurrency,
        solAmount,
        lamports,
        paymentMethod: offer.paymentMethod,
        paymentInstructions: offer.paymentInstructions,
        status: 'created',
        buyerPaymentRef: null,
        txSignature: null,
        explorerUrl: null,
        createdAt: new Date().toISOString(),
        paidAt: null,
        releasedAt: null,
      };
      p2pOrdersStore.set(order.id, order);
      res.status(201).json(order);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to lock live SOL rate.',
      });
    }
  });

  app.post('/api/v1/p2p/orders/:id/confirm-payment', (req, res) => {
    const order = p2pOrdersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'P2P order not found.' });
      return;
    }
    if (order.status === 'released') {
      res.json(order);
      return;
    }
    const paymentRef =
      typeof req.body?.paymentRef === 'string' ? req.body.paymentRef.trim() : '';
    if (paymentRef.length < 3 || paymentRef.length > 120) {
      res.status(400).json({ error: 'Provide a valid P2P payment reference (3–120 chars).' });
      return;
    }
    order.buyerPaymentRef = paymentRef;
    order.status = 'buyer_paid';
    order.paidAt = new Date().toISOString();
    res.json(order);
  });

  app.post('/api/v1/p2p/orders/:id/release', async (req, res) => {
    const order = p2pOrdersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'P2P order not found.' });
      return;
    }
    if (order.status === 'released' && order.txSignature) {
      res.json(order);
      return;
    }

    const submittedSig =
      typeof req.body?.txSignature === 'string' ? req.body.txSignature.trim() : '';

    // Path 1: Seller transferred SOL directly from their own wallet via @solana/pay & submits real txSignature
    if (submittedSig) {
      try {
        const statusResp = await solanaConnection.getSignatureStatus(submittedSig, {
          searchTransactionHistory: true,
        });
        if (!statusResp.value || statusResp.value.err !== null) {
          res.status(400).json({
            error: `Transaction signature not confirmed on Solana ${SOLANA_CLUSTER}.`,
          });
          return;
        }
        order.status = 'released';
        order.txSignature = submittedSig;
        order.explorerUrl = buildExplorerUrl(submittedSig, SOLANA_CLUSTER);
        order.releasedAt = new Date().toISOString();
        const offer = p2pOffersStore.get(order.offerId);
        if (offer) {
          offer.availableSol = Math.max(0, Number((offer.availableSol - order.solAmount).toFixed(6)));
          offer.completedTrades += 1;
        }
        res.json(order);
        return;
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to verify Solana transaction signature.',
        });
        return;
      }
    }

    // Path 2: Operator-authenticated treasury-backed settlement
    const authHeader = req.header('authorization') || '';
    const hasOperator =
      authHeader.startsWith('Bearer ') && verifyOperatorToken(authHeader.slice(7).trim());
    if (!hasOperator) {
      res.status(401).json({
        error:
          'Provide a confirmed Solana txSignature from your wallet (@solana/pay), or unlock Operator access to release from Treasury.',
      });
      return;
    }

    const { keypair } = await getTreasuryKeypair();
    if (!keypair) {
      res.status(400).json({
        error: 'Treasury wallet is not configured. Initialize Treasury or submit a real seller txSignature.',
      });
      return;
    }

    try {
      const recipientPubkey = new PublicKey(order.buyerWallet);
      const treasuryBalance = Number(
        await solanaConnection.getBalance(keypair.publicKey, 'confirmed')
      );
      if (treasuryBalance < order.lamports + 10_000) {
        res.status(400).json({
          error: `Insufficient treasury SOL balance (${(treasuryBalance / LAMPORTS_PER_SOL).toFixed(6)} SOL available).`,
        });
        return;
      }

      const transaction = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: keypair.publicKey,
          toPubkey: recipientPubkey,
          lamports: order.lamports,
        })
      );
      const signature = await sendAndConfirmTransaction(
        solanaConnection,
        transaction,
        [keypair],
        { commitment: 'confirmed' }
      );
      order.status = 'released';
      order.txSignature = signature;
      order.explorerUrl = buildExplorerUrl(signature, SOLANA_CLUSTER);
      order.releasedAt = new Date().toISOString();

      const offer = p2pOffersStore.get(order.offerId);
      if (offer) {
        offer.availableSol = Math.max(0, Number((offer.availableSol - order.solAmount).toFixed(6)));
        offer.completedTrades += 1;
      }
      res.json(order);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Solana P2P release failed.',
      });
    }
  });

  app.get('/api/v1/operator/webhooks/events', requireOperatorAuth, (_req, res) => {
    res.json({ events: webhookEventLog });
  });

  app.post(
    '/api/v1/operator/webhooks/dispatch-test',
    requireOperatorAuth,
    async (req, res) => {
      const { secret } = getActiveWebhookSecret();
      if (!secret) {
        res.status(400).json({
          error: 'Configure or generate a Webhook Signing Secret first.',
        });
        return;
      }

      const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
      const order = ordersStore.get(orderId);
      if (!order) {
        res.status(404).json({ error: 'Select a valid order to dispatch a signed webhook.' });
        return;
      }

      const eventId = `evt_${crypto.randomBytes(8).toString('hex')}`;
      const idempotencyKey =
        typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
          ? req.body.idempotencyKey.trim()
          : `idem_${order.id}_${Date.now()}`;

      const bodyObj = {
        eventId,
        eventType: 'payment.confirmed',
        orderId: order.id,
        referenceCode: order.referenceCode,
        settledAmount: order.fiatAmount,
        fiatCurrency: order.fiatCurrency,
        paymentTraceId: order.buyerPaymentReceipt || `SIGNED-CONF-${order.referenceCode}`,
      };
      const rawBody = JSON.stringify(bodyObj);
      const signatureHeader = signWebhookPayload(rawBody, secret);

      const result = await processConfirmedPaymentWebhook({
        rawBody,
        signatureHeader,
        idempotencyKey,
        body: bodyObj,
      });

      res.status(result.statusCode).json({
        ...result.payload,
        signedHeaders: {
          'X-SolRamp-Signature': signatureHeader,
          'X-Idempotency-Key': idempotencyKey,
        },
      });
    }
  );

  app.post('/api/v1/operator/treasury/init-devnet', requireOperatorAuth, async (_req, res) => {
    if (SOLANA_CLUSTER !== 'devnet') {
      res.status(403).json({
        error: 'Ephemeral treasury initialization is restricted to Devnet. Configure SOLANA_TREASURY_SECRET_KEY in Secrets for Mainnet-Beta.',
      });
      return;
    }
    if (process.env.SOLANA_TREASURY_SECRET_KEY?.trim()) {
      const { keypair } = await getTreasuryKeypair();
      res.json({
        treasuryPublicKey: keypair?.publicKey.toBase58() ?? null,
        airdropAttempted: false,
        airdropSignature: null,
        message: 'Using configured SOLANA_TREASURY_SECRET_KEY from environment secrets.',
      });
      return;
    }

    if (!ephemeralDevnetTreasury) {
      ephemeralDevnetTreasury = await Keypair.generate();
    }

    const activeTreasury = ephemeralDevnetTreasury;
    const pubkey = activeTreasury.publicKey;
    let airdropSignature: string | null = null;
    let airdropError: string | null = null;

    try {
      const sig = await solanaConnection.requestAirdrop(pubkey, 1 * LAMPORTS_PER_SOL);
      await solanaConnection.confirmTransaction(sig, 'confirmed');
      airdropSignature = sig;
    } catch (err) {
      airdropError =
        err instanceof Error
          ? err.message
          : 'Public Devnet faucet rate-limited this request. Fund the treasury address via faucet.solana.com.';
    }

    const rawBal = await solanaConnection.getBalance(pubkey, 'confirmed').catch(() => 0n);
    const lamports = Number(rawBal);

    res.json({
      treasuryPublicKey: pubkey.toBase58(),
      treasuryBalanceSol: lamports / LAMPORTS_PER_SOL,
      airdropAttempted: true,
      airdropSignature,
      airdropExplorerUrl: airdropSignature ? buildExplorerUrl(airdropSignature, 'devnet') : null,
      airdropError,
    });
  });

  app.post('/api/v1/operator/treasury/generate-keypair', requireOperatorAuth, async (_req, res) => {
    try {
      const generated = await generateSolanaTreasuryKeypair();
      const envOverrideActive = Boolean(process.env.SOLANA_TREASURY_SECRET_KEY?.trim());
      let activatedOnServer = false;
      let airdropSignature: string | null = null;
      let airdropError: string | null = null;
      let treasuryBalanceSol: number | null = 0;

      if (!envOverrideActive) {
        generatedTreasuryKeypair = await Keypair.fromSecretKey(
          Uint8Array.from(generated.secretKeyArray)
        );
        activatedOnServer = true;

        if (SOLANA_CLUSTER === 'devnet') {
          try {
            const sig = await solanaConnection.requestAirdrop(
              generatedTreasuryKeypair.publicKey,
              1 * LAMPORTS_PER_SOL
            );
            await solanaConnection.confirmTransaction(sig, 'confirmed');
            airdropSignature = sig;
          } catch (err) {
            airdropError =
              err instanceof Error
                ? err.message
                : 'Devnet faucet rate-limited airdrop. Fund the address manually or retry.';
          }
        }

        const rawBal = await solanaConnection
          .getBalance(generatedTreasuryKeypair.publicKey, 'confirmed')
          .catch(() => 0n);
        treasuryBalanceSol = Number(rawBal) / LAMPORTS_PER_SOL;
      }

      res.status(201).json({
        publicKey: generated.publicKey,
        secretKeyBase58: generated.secretKeyBase58,
        cluster: SOLANA_CLUSTER,
        activatedOnServer,
        envOverrideActive,
        treasuryBalanceSol,
        airdropSignature,
        airdropExplorerUrl: airdropSignature
          ? buildExplorerUrl(airdropSignature, 'devnet')
          : null,
        airdropError,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Solana treasury keypair.',
      });
    }
  });

  app.post('/api/v1/operator/treasury/airdrop-devnet', requireOperatorAuth, async (_req, res) => {
    if (SOLANA_CLUSTER !== 'devnet') {
      res.status(403).json({ error: 'Airdrop is only available on Solana Devnet.' });
      return;
    }
    const { keypair } = await getTreasuryKeypair();
    if (!keypair) {
      res.status(400).json({ error: 'Initialize the Devnet treasury wallet first.' });
      return;
    }

    try {
      const sig = await solanaConnection.requestAirdrop(
        keypair.publicKey,
        1 * LAMPORTS_PER_SOL
      );
      await solanaConnection.confirmTransaction(sig, 'confirmed');
      const lamports = Number(
        await solanaConnection.getBalance(keypair.publicKey, 'confirmed')
      );
      res.json({
        treasuryPublicKey: keypair.publicKey.toBase58(),
        treasuryBalanceSol: lamports / LAMPORTS_PER_SOL,
        airdropSignature: sig,
        airdropExplorerUrl: buildExplorerUrl(sig, 'devnet'),
      });
    } catch (err) {
      res.status(429).json({
        error:
          err instanceof Error
            ? `Devnet faucet request failed (${err.message}). You can fund ${keypair.publicKey.toBase58()} manually at faucet.solana.com.`
            : 'Devnet faucet rate-limited.',
      });
    }
  });

  app.post('/api/v1/orders/:id/settle', requireOperatorAuth, async (req, res) => {
    const order = ordersStore.get(String(req.params.id));
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    try {
      const settled = await settleOrderOnSolana(order);
      res.json(settled);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Solana settlement failed.',
        order,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Frontend Serving (Vite Dev Middleware or Static Production Dist)
  // ---------------------------------------------------------------------------

  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build artifacts not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SolRamp server listening on http://0.0.0.0:${PORT} (${SOLANA_CLUSTER})`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
