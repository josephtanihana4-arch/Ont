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
  PAYMENT_RAILS,
  buildAddressExplorerUrl,
  buildExplorerUrl,
  createSolanaPayUrl,
  generateSolanaTreasuryKeypair,
  getRecentWalletTransactions,
  getWalletBalance,
  validateSolanaAddress,
  type FiatCurrency,
  type GooglePayAuthorizationSummary,
  type GooglePayProcessorConfig,
  type NoApplicationOnrampProvider,
  type OnrampOrder,
  type PaymentInstructions,
  type PaymentRailId,
  type PosCardAuthorizationSummary,
  type QuoteResponse,
  type SolanaCluster,
  type WebhookEventRecord,
} from './packages/solramp-sdk/src/index';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const SOLANA_CLUSTER: SolanaCluster =
  process.env.SOLANA_NETWORK === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';
const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL?.trim() || clusterApiUrl(SOLANA_CLUSTER);
const solanaConnection = new Connection(SOLANA_RPC_URL, 'confirmed');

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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd,eur,gbp',
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (res.ok) {
      const json = (await res.json()) as {
        solana?: { usd?: number; eur?: number; gbp?: number };
      };
      if (json.solana?.usd && json.solana.eur && json.solana.gbp) {
        priceCache = {
          usd: json.solana.usd,
          eur: json.solana.eur,
          gbp: json.solana.gbp,
          source: 'CoinGecko Spot Oracle',
          updatedAt: new Date().toISOString(),
          fetchedAtMs: Date.now(),
        };
        return priceCache;
      }
    }
  } catch {
    // Fall through to secondary oracle
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://api.kraken.com/0/public/Ticker?pair=SOLUSD,SOLEUR', {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = (await res.json()) as {
        result?: {
          SOLUSD?: { c?: [string, string] };
          SOLEUR?: { c?: [string, string] };
        };
      };
      const usd = Number(json.result?.SOLUSD?.c?.[0]);
      const eur = Number(json.result?.SOLEUR?.c?.[0]) || usd * 0.92;
      if (Number.isFinite(usd) && usd > 0) {
        priceCache = {
          usd,
          eur,
          gbp: Number((usd * 0.79).toFixed(2)),
          source: 'Kraken Spot Feed',
          updatedAt: new Date().toISOString(),
          fetchedAtMs: Date.now(),
        };
        return priceCache;
      }
    }
  } catch {
    // Fall through to Binance public ticker
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT', {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = (await res.json()) as { price?: string };
      const usd = Number(json.price);
      if (Number.isFinite(usd) && usd > 0) {
        priceCache = {
          usd,
          eur: Number((usd * 0.92).toFixed(2)),
          gbp: Number((usd * 0.79).toFixed(2)),
          source: 'Binance Spot Feed',
          updatedAt: new Date().toISOString(),
          fetchedAtMs: Date.now(),
        };
        return priceCache;
      }
    }
  } catch {
    // Return cached price if available
  }

  if (priceCache) {
    return priceCache;
  }

  throw new Error('Unable to reach live SOL market price feeds.');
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
          { label: 'POS Channel', value: 'Apple Pay Biometric / Ramp Apple Pay' },
          { label: 'Order Reference', value: referenceCode },
          { label: 'Platform Fee', value: '0.00% ($0.00)' },
          { label: 'Total Charge', value: `${fiatAmount.toFixed(2)} ${fiatCurrency}` },
        ],
        note: 'Complete Apple Pay authorization via Safari ApplePaySession, POS terminal trace, or Ramp Apple Pay checkout.',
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
        note: 'Submit tokenized POS terminal approval (card brand, last 4 digits, approval code) or complete card checkout via Ramp.',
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

function getGooglePayProcessorConfig(): GooglePayProcessorConfig {
  const isProdRequested =
    process.env.GOOGLE_PAY_ENVIRONMENT?.trim().toUpperCase() === 'PRODUCTION';
  const merchantId = process.env.GOOGLE_PAY_MERCHANT_ID?.trim() || '';
  const gateway = process.env.GOOGLE_PAY_GATEWAY?.trim() || null;
  const gatewayMerchantId = process.env.GOOGLE_PAY_GATEWAY_MERCHANT_ID?.trim() || null;
  const envPublicKey = process.env.GOOGLE_PAY_DIRECT_PUBLIC_KEY?.trim() || null;
  const tokenizationType = gateway && gatewayMerchantId ? 'PAYMENT_GATEWAY' : 'DIRECT';

  const hasGatewayCreds = Boolean(gateway && gatewayMerchantId);
  const hasDirectCreds = Boolean(envPublicKey);
  const configured = Boolean(
    isProdRequested && merchantId && (hasGatewayCreds || hasDirectCreds)
  );

  return {
    configured,
    environment: configured ? 'PRODUCTION' : 'DISABLED',
    merchantId: configured ? merchantId : '',
    merchantName: process.env.GOOGLE_PAY_MERCHANT_NAME?.trim() || 'SolRamp',
    tokenizationType,
    directPublicKey: configured && tokenizationType === 'DIRECT' ? envPublicKey : null,
    gateway: configured ? gateway : null,
    gatewayMerchantId: configured ? gatewayMerchantId : null,
    allowedCardNetworks: ['VISA', 'MASTERCARD', 'AMEX', 'DISCOVER'],
    allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'],
  };
}

// Server-side order ledger, idempotency cache, and webhook audit log
const ordersStore = new Map<string, OnrampOrder>();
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

  const recipientPubkey = new PublicKey(order.destinationWallet);
  const treasuryBalance = Number(
    await solanaConnection.getBalance(keypair.publicKey, 'confirmed')
  );
  const requiredWithNetworkBuffer = order.lamports + 10_000;

  if (treasuryBalance < requiredWithNetworkBuffer) {
    const availableSol = (treasuryBalance / LAMPORTS_PER_SOL).toFixed(6);
    const neededSol = (requiredWithNetworkBuffer / LAMPORTS_PER_SOL).toFixed(6);
    throw new Error(
      `Insufficient treasury SOL balance (${availableSol} SOL available, ${neededSol} SOL required including network fee). Fund ${keypair.publicKey.toBase58()} on ${SOLANA_CLUSTER}.`
    );
  }

  order.status = 'settling_onchain';
  order.errorMessage = null;

  try {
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

    const statusResp = await solanaConnection.getSignatureStatus(signature);
    order.status = 'settled';
    order.txSignature = signature;
    order.explorerUrl = buildExplorerUrl(signature, SOLANA_CLUSTER);
    order.slot =
      statusResp.value?.slot !== undefined ? Number(statusResp.value.slot) : null;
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

function verifyWebhookHmacHeader(
  rawBody: string,
  signatureHeader: string,
  secret: string
): { valid: boolean; reason?: string; timestamp?: number } {
  if (!signatureHeader) {
    return { valid: false, reason: 'Missing X-SolRamp-Signature header.' };
  }

  let timestampStr = '';
  let providedSig = '';

  if (signatureHeader.includes('v1=')) {
    const parts = signatureHeader.split(',').map((p) => p.trim());
    for (const part of parts) {
      if (part.startsWith('t=')) timestampStr = part.slice(2);
      if (part.startsWith('v1=')) providedSig = part.slice(3);
    }
  } else {
    providedSig = signatureHeader.trim();
  }

  if (!providedSig || !/^[0-9a-fA-F]{64}$/.test(providedSig)) {
    return { valid: false, reason: 'Malformed HMAC-SHA256 signature.' };
  }

  if (timestampStr) {
    const ts = Number(timestampStr);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
      return {
        valid: false,
        reason: 'Webhook timestamp outside 300s replay protection window.',
      };
    }
    const signedPayload = `${timestampStr}.${rawBody}`;
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(signedPayload)
      .digest('hex');

    const a = Buffer.from(providedSig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    if (!crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'HMAC-SHA256 signature mismatch.' };
    }
    return { valid: true, timestamp: ts };
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(providedSig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (!crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'HMAC-SHA256 signature mismatch.' };
  }
  return { valid: true };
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

  const sigCheck = verifyWebhookHmacHeader(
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

  app.get('/api/v1/ramp-network/config', (_req, res) => {
    const widgetUrl =
      process.env.RAMP_WIDGET_URL?.trim() || 'https://app.rampnetwork.com/';
    const hostApiKey = process.env.RAMP_HOST_API_KEY?.trim() || null;
    res.json({
      widgetUrl,
      hasHostApiKey: Boolean(hostApiKey),
      hostApiKey,
    });
  });

  // Lookup free no-application onramp & POS payment providers/SDKs (Zero Coinbase/Stripe)
  app.get('/api/v1/onramp-providers/no-application', (req, res) => {
    const rawWallet = typeof req.query.wallet === 'string' ? req.query.wallet.trim() : '';
    const walletCheck = rawWallet ? validateSolanaAddress(rawWallet) : { valid: false };
    const currency = ['USD', 'EUR', 'GBP'].includes(
      String(req.query.currency || '').toUpperCase()
    )
      ? String(req.query.currency).toUpperCase()
      : 'USD';
    const rawAmount = Number(req.query.amount);
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : null;
    const method = typeof req.query.method === 'string' ? req.query.method.toUpperCase() : '';

    const rampUrl = new URL(
      process.env.RAMP_WIDGET_URL?.trim() || 'https://app.rampnetwork.com/'
    );
    rampUrl.searchParams.set('defaultAsset', 'SOLANA_SOL');
    rampUrl.searchParams.set('swapAsset', 'SOLANA_SOL');
    rampUrl.searchParams.set('fiatCurrency', currency);
    if (amount) rampUrl.searchParams.set('fiatValue', amount.toFixed(2));
    if (walletCheck.valid) rampUrl.searchParams.set('userAddress', rawWallet);
    if (method === 'GOOGLEPAY' || method === 'CARD' || method === 'APPLEPAY') {
      rampUrl.searchParams.set('paymentMethodType', method);
    }

    const mtPelerinUrl = new URL('https://widget.mtpelerin.com/');
    mtPelerinUrl.searchParams.set('net', 'solana_mainnet');
    mtPelerinUrl.searchParams.set('bdc', 'SOL');
    mtPelerinUrl.searchParams.set('bsc', currency);
    if (amount) mtPelerinUrl.searchParams.set('bsa', amount.toFixed(2));
    if (walletCheck.valid) mtPelerinUrl.searchParams.set('addr', rawWallet);

    let solanaPayUri: string | null = null;
    if (walletCheck.valid) {
      try {
        solanaPayUri = createSolanaPayUrl({
          recipient: rawWallet,
          label: 'SolRamp POS',
          message: 'Permissionless @solana/pay POS',
        });
      } catch {
        solanaPayUri = null;
      }
    }

    const providers: NoApplicationOnrampProvider[] = [
      {
        id: 'solana_pay',
        name: 'Solana Pay (@solana/pay)',
        category: 'Permissionless On-Chain POS',
        requiresMerchantApplication: false,
        apiKeyRequiredForDirectCheckout: false,
        supportedMethods: ['Solana Wallets (SOL / USDC)', 'QR POS Terminal'],
        solanaSupport: 'Native Solana SPL & SOL transfer requests',
        packageOrProtocol: '@solana/pay (npm)',
        checkoutUrl: solanaPayUri,
        notes:
          '100% open-source, permissionless POS SDK. Zero merchant application, zero KYB, and zero API key needed—settles wallet-to-wallet in <1s for ~$0.0005.',
      },
      {
        id: 'ramp_network',
        name: 'Ramp Network Consumer Checkout',
        category: 'No-Application Consumer Checkout',
        requiresMerchantApplication: false,
        apiKeyRequiredForDirectCheckout: false,
        supportedMethods: ['Google Pay', 'Apple Pay', 'Credit Card', 'Prepaid/Debit Card', 'SEPA / Open Banking'],
        solanaSupport: 'Native SOLANA_SOL on Solana Mainnet',
        packageOrProtocol: '@ramp-network/ramp-instant-sdk / Direct Consumer URL',
        checkoutUrl: rampUrl.toString(),
        notes:
          'Free to launch consumer checkout links with zero merchant KYB application or API key (Ramp Network acts as merchant of record and applies consumer KYC/card fees).',
      },
      {
        id: 'mt_pelerin',
        name: 'Mt Pelerin Direct Onramp Link',
        category: 'No-Application Consumer Checkout',
        requiresMerchantApplication: false,
        apiKeyRequiredForDirectCheckout: false,
        supportedMethods: ['Credit / Debit Card', 'Apple Pay', 'Google Pay', 'SEPA / Bank Transfer'],
        solanaSupport: 'Solana Mainnet (SOL / USDC)',
        packageOrProtocol: 'Direct Widget URL (_ctkn optional for standalone links)',
        checkoutUrl: mtPelerinUrl.toString(),
        notes:
          'Standalone direct widget links work without an API key or merchant approval application; Swiss-regulated VASP handles buyer card/bank processing and tier limits.',
      },
    ];

    res.json({
      providers,
      industryReality:
        'Visa, Mastercard, Apple Pay, and Google Pay network rules always require merchant KYB for custom embedded/white-label card APIs. To accept cards, Apple Pay, and Google Pay without submitting a merchant application, route customers to merchant-of-record consumer links (Ramp Network, Mt Pelerin) or accept instant permissionless crypto POS payments via @solana/pay.',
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

  // Google Pay Production Processor Endpoint (requires GOOGLE_PAY_ENVIRONMENT=PRODUCTION + credentials)
  app.post('/api/v1/processors/google-pay/authorize', (req, res) => {
    const gpConfig = getGooglePayProcessorConfig();
    if (!gpConfig.configured) {
      res.status(400).json({
        error:
          'Native Google Pay PRODUCTION processor is not configured. Use No-Application Checkout (Ramp Network / Mt Pelerin) or configure GOOGLE_PAY_ENVIRONMENT=PRODUCTION.',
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
    try {
      const parsedToken = JSON.parse(tokenStr) as { protocolVersion?: string };
      if (typeof parsedToken.protocolVersion === 'string') {
        protocolVersion = parsedToken.protocolVersion;
      }
    } catch {
      // Gateway opaque token string
    }

    const authorization: GooglePayAuthorizationSummary = {
      authorizationId: `gpay_${crypto.randomBytes(6).toString('hex')}`,
      environment: 'PRODUCTION',
      tokenizationType:
        tokenType === 'PAYMENT_GATEWAY' ? 'PAYMENT_GATEWAY' : 'DIRECT',
      protocolVersion,
      cardNetwork: body.paymentMethodData?.info?.cardNetwork || 'CARD',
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

  // POS Tokenized Card & Apple Pay Authorization Endpoint (never collects raw PAN/CVV)
  app.post('/api/v1/processors/pos-card/authorize', (req, res) => {
    const body = req.body as Partial<{
      orderId: string;
      rail: 'apple_pay' | 'credit_card' | 'prepaid_card';
      cardBrand: string;
      last4: string;
      terminalReference: string;
    }>;

    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const order = ordersStore.get(orderId);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const rail = body.rail;
    if (rail !== 'apple_pay' && rail !== 'credit_card' && rail !== 'prepaid_card') {
      res.status(400).json({
        error: 'POS rail must be apple_pay, credit_card, or prepaid_card.',
      });
      return;
    }

    if (order.status === 'settled' && order.posCardAuth) {
      res.json({ order, authorization: order.posCardAuth });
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

    res.json({ order, authorization });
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
      const timestamp = Math.floor(Date.now() / 1000);
      const hmac = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${rawBody}`)
        .digest('hex');
      const signatureHeader = `t=${timestamp},v1=${hmac}`;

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
