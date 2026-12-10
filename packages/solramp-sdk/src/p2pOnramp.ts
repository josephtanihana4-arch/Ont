import { Connection, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type Keypair } from '@solana/web3.js';
import { buildExplorerUrl, validateSolanaAddress } from './solana';
import type { FiatCurrency, SolanaCluster } from './types';

export type P2PPaymentMethodId =
  | 'zelle'
  | 'revolut'
  | 'sepa_instant'
  | 'cash_app'
  | 'direct_bank'
  | 'in_person_cash';

export interface P2PPaymentMethodInfo {
  id: P2PPaymentMethodId;
  name: string;
  category: 'Instant Bank' | 'Mobile P2P' | 'Local / Cash';
  supportedCurrencies: FiatCurrency[];
  typicalSpeed: string;
  notes: string;
}

export const P2P_PAYMENT_METHODS: P2PPaymentMethodInfo[] = [
  {
    id: 'zelle',
    name: 'Zelle Direct P2P',
    category: 'Mobile P2P',
    supportedCurrencies: ['USD'],
    typicalSpeed: '< 2 minutes',
    notes: 'Direct US bank-to-bank instant transfer via email or phone number. No fees, no corporate intermediary.',
  },
  {
    id: 'revolut',
    name: 'Revolut Pay / Revtag',
    category: 'Mobile P2P',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    typicalSpeed: 'Instant',
    notes: 'Instant cross-border peer-to-peer fiat transfer with zero markup between Revolut handles.',
  },
  {
    id: 'sepa_instant',
    name: 'SEPA Instant Credit',
    category: 'Instant Bank',
    supportedCurrencies: ['EUR'],
    typicalSpeed: '< 20 seconds',
    notes: 'European real-time account transfer direct to seller IBAN. Zero intermediary fees.',
  },
  {
    id: 'cash_app',
    name: 'Cash App Pay',
    category: 'Mobile P2P',
    supportedCurrencies: ['USD', 'GBP'],
    typicalSpeed: '< 1 minute',
    notes: 'Instant direct transfer via $cashtag without corporate onramp approval.',
  },
  {
    id: 'direct_bank',
    name: 'Direct Wire / FedNow Transfer',
    category: 'Instant Bank',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    typicalSpeed: 'Instant – 15 min',
    notes: 'High-limit bank account transfer matched by transaction reference code.',
  },
  {
    id: 'in_person_cash',
    name: 'In-Person Cash / Local POS',
    category: 'Local / Cash',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    typicalSpeed: 'Instant at handover',
    notes: 'Physical cash handover verified with on-chain @solana/pay transfer upon receipt.',
  },
];

export interface P2POffer {
  id: string;
  sellerName: string;
  sellerWallet: string;
  fiatCurrency: FiatCurrency;
  paymentMethod: P2PPaymentMethodId;
  minAmount: number;
  maxAmount: number;
  availableSol: number;
  pricePerSolUsd: number;
  paymentInstructions: string;
  reputationScore: number;
  completedTrades: number;
  isTreasuryBacked: boolean;
  createdAt: string;
}

export interface P2POrder {
  id: string;
  offerId: string;
  buyerWallet: string;
  sellerWallet: string;
  fiatAmount: number;
  fiatCurrency: FiatCurrency;
  solAmount: number;
  lamports: number;
  paymentMethod: P2PPaymentMethodId;
  paymentInstructions: string;
  status: 'created' | 'buyer_paid' | 'released' | 'cancelled';
  buyerPaymentRef: string | null;
  txSignature: string | null;
  explorerUrl: string | null;
  createdAt: string;
  paidAt: string | null;
  releasedAt: string | null;
}

export interface CreateP2POfferInput {
  sellerName: string;
  sellerWallet: string;
  fiatCurrency: FiatCurrency;
  paymentMethod: P2PPaymentMethodId;
  minAmount: number;
  maxAmount: number;
  availableSol: number;
  paymentInstructions: string;
}

export interface CreateP2POrderInput {
  offerId: string;
  buyerWallet: string;
  fiatAmount: number;
}

/**
 * Free P2P Non-Custodial Onramp Client
 * No sales rep, no commercial company contract, no business API keys.
 */
export class FreeP2POnrampEngine {
  private readonly baseUrl: string;

  constructor(baseUrl: string = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async listOffers(currency?: FiatCurrency): Promise<P2POffer[]> {
    const qs = currency ? `?currency=${currency}` : '';
    const res = await fetch(`${this.baseUrl}/api/v1/p2p/offers${qs}`);
    if (!res.ok) {
      throw new Error(`Failed to list P2P offers: ${res.statusText}`);
    }
    const data = await res.json();
    return data.offers;
  }

  async createOffer(input: CreateP2POfferInput): Promise<P2POffer> {
    const check = validateSolanaAddress(input.sellerWallet);
    if (!check.valid) {
      throw new Error('Invalid seller Solana wallet address.');
    }
    const res = await fetch(`${this.baseUrl}/api/v1/p2p/offers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to create P2P offer');
    }
    return res.json();
  }

  async createOrder(input: CreateP2POrderInput): Promise<P2POrder> {
    const check = validateSolanaAddress(input.buyerWallet);
    if (!check.valid) {
      throw new Error('Invalid buyer Solana destination address.');
    }
    const res = await fetch(`${this.baseUrl}/api/v1/p2p/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to create P2P purchase order');
    }
    return res.json();
  }

  async confirmPayment(orderId: string, paymentRef: string): Promise<P2POrder> {
    const res = await fetch(`${this.baseUrl}/api/v1/p2p/orders/${encodeURIComponent(orderId)}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentRef }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to confirm P2P payment');
    }
    return res.json();
  }

  async releaseSol(orderId: string, operatorToken?: string): Promise<P2POrder> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (operatorToken) {
      headers.Authorization = `Bearer ${operatorToken}`;
    }
    const res = await fetch(`${this.baseUrl}/api/v1/p2p/orders/${encodeURIComponent(orderId)}/release`, {
      method: 'POST',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to release SOL on-chain');
    }
    return res.json();
  }
}
