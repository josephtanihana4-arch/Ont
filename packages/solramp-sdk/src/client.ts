import type {
  CreateOrderInput,
  FiatCurrency,
  GooglePayProcessorConfig,
  NoApplicationOnrampProvider,
  OnrampOrder,
  PaymentRailInfo,
  PosCardAuthorizationSummary,
  QuoteResponse,
  SolRampClientConfig,
  SolanaCluster,
  SolanaNetworkHealth,
  WalletInspectResult,
} from './types';
import {
  buildAddressExplorerUrl,
  createSolanaConnection,
  getRecentWalletTransactions,
  getWalletBalance,
  validateSolanaAddress,
} from './solana';

export const PAYMENT_RAILS: PaymentRailInfo[] = [
  {
    id: 'google_pay',
    name: 'Google Pay POS & Web Processor',
    shortLabel: 'Google Pay',
    settlementWindow: 'Instant Auth',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 5,
    maxAmount: 5000,
    description:
      'No-application Google Pay checkout (Ramp Network / Mt Pelerin) or Production Google Pay Web API if merchant credentials are set.',
  },
  {
    id: 'apple_pay',
    name: 'Apple Pay POS Terminal',
    shortLabel: 'Apple Pay',
    settlementWindow: 'Instant Auth',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 5,
    maxAmount: 5000,
    description:
      'Apple Pay biometric POS rail (Safari ApplePaySession & Ramp Apple Pay checkout).',
  },
  {
    id: 'credit_card',
    name: 'Credit Card POS Rail',
    shortLabel: 'Credit Card',
    settlementWindow: 'Instant Auth',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 10,
    maxAmount: 5000,
    description:
      'Visa, Mastercard, Amex & Discover POS authorization with 3DS trace capture.',
  },
  {
    id: 'prepaid_card',
    name: 'Prepaid Card POS Rail',
    shortLabel: 'Prepaid Card',
    settlementWindow: 'Instant Auth',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 10,
    maxAmount: 1500,
    description:
      'Prepaid Visa/Mastercard & reloadable debit POS authorization rail.',
  },
  {
    id: 'bank_ach',
    name: 'Instant Bank Transfer (FedNow / ACH)',
    shortLabel: 'Bank Transfer',
    settlementWindow: 'Instant – 15 min',
    supportedCurrencies: ['USD'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 5,
    maxAmount: 25000,
    description:
      'Direct bank-to-treasury transfer verified via HMAC-signed bank webhook.',
  },
  {
    id: 'sepa_instant',
    name: 'SEPA Instant Credit Transfer',
    shortLabel: 'SEPA Instant',
    settlementWindow: '< 30 seconds',
    supportedCurrencies: ['EUR'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 5,
    maxAmount: 25000,
    description:
      'Real-time Eurozone IBAN settlement verified via direct bank webhook.',
  },
  {
    id: 'debit_direct',
    name: 'Direct Debit Card Rail',
    shortLabel: 'Debit Card',
    settlementWindow: 'Instant',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 10,
    maxAmount: 5000,
    description:
      'Self-hosted card clearing rail with merchant-absorbed network cost.',
  },
  {
    id: 'wire_transfer',
    name: 'Domestic & SWIFT Wire Transfer',
    shortLabel: 'Wire Transfer',
    settlementWindow: 'Same business day',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 100,
    maxAmount: 250000,
    description:
      'High-limit institutional settlement for large Solana liquidity buys.',
  },
  {
    id: 'p2p_instant',
    name: 'Instant P2P Bank Handle (Zelle / Faster Payments)',
    shortLabel: 'P2P Instant',
    settlementWindow: '< 2 minutes',
    supportedCurrencies: ['USD', 'GBP'],
    feePercent: 0,
    flatFee: 0,
    minAmount: 5,
    maxAmount: 5000,
    description:
      'Zero-fee peer-to-treasury handle transfer matched by unique reference.',
  },
];

export class SolRampApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'SolRampApiError';
    this.status = status;
    this.code = code;
  }
}

export class SolRampClient {
  private readonly apiBaseUrl: string;
  private readonly cluster: SolanaCluster;
  private readonly rpcUrl?: string;

  constructor(config: SolRampClientConfig) {
    this.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, '');
    this.cluster = config.cluster ?? 'devnet';
    this.rpcUrl = config.rpcUrl;
  }

  private async request<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const res = await fetch(`${this.apiBaseUrl}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });

    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    } & T;

    if (!res.ok) {
      throw new SolRampApiError(
        data.error || `Request failed with status ${res.status}`,
        res.status,
        data.code
      );
    }

    return data;
  }

  async getHealth(): Promise<SolanaNetworkHealth> {
    return this.request<SolanaNetworkHealth>('/api/v1/health');
  }

  async getPaymentRails(): Promise<PaymentRailInfo[]> {
    const res = await this.request<{ rails: PaymentRailInfo[] }>(
      '/api/v1/rails'
    );
    return res.rails;
  }

  async getGooglePayConfig(): Promise<GooglePayProcessorConfig> {
    return this.request<GooglePayProcessorConfig>('/api/v1/google-pay/config');
  }

  async listNoApplicationProviders(params?: {
    wallet?: string;
    amount?: number;
    currency?: FiatCurrency;
    method?: 'GOOGLEPAY' | 'CARD' | 'APPLEPAY';
  }): Promise<{
    providers: NoApplicationOnrampProvider[];
    industryReality: string;
  }> {
    const qs = new URLSearchParams();
    if (params?.wallet) qs.set('wallet', params.wallet);
    if (params?.amount && params.amount > 0) qs.set('amount', String(params.amount));
    if (params?.currency) qs.set('currency', params.currency);
    if (params?.method) qs.set('method', params.method);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/v1/onramp-providers/no-application${suffix}`);
  }

  async getQuote(params: {
    fiatAmount: number;
    fiatCurrency: FiatCurrency;
  }): Promise<QuoteResponse> {
    const qs = new URLSearchParams({
      amount: String(params.fiatAmount),
      currency: params.fiatCurrency,
    });
    return this.request<QuoteResponse>(`/api/v1/quote?${qs.toString()}`);
  }

  async inspectWallet(address: string): Promise<WalletInspectResult> {
    const validation = validateSolanaAddress(address);
    if (!validation.valid) {
      return {
        address: address.trim(),
        valid: false,
        isOnCurve: false,
        cluster: this.cluster,
        balanceSol: null,
        lamports: null,
        recentSignatures: [],
        explorerUrl: '',
      };
    }

    try {
      return await this.request<WalletInspectResult>(
        `/api/v1/solana/wallet/${encodeURIComponent(address.trim())}`
      );
    } catch {
      const connection = createSolanaConnection(this.cluster, this.rpcUrl);
      const [bal, sigs] = await Promise.all([
        getWalletBalance(connection, address),
        getRecentWalletTransactions(connection, address, this.cluster, 8),
      ]);
      return {
        address: address.trim(),
        valid: true,
        isOnCurve: validation.isOnCurve,
        cluster: this.cluster,
        balanceSol: bal.sol,
        lamports: bal.lamports,
        recentSignatures: sigs,
        explorerUrl: buildAddressExplorerUrl(address.trim(), this.cluster),
      };
    }
  }

  async createOrder(input: CreateOrderInput): Promise<OnrampOrder> {
    const validation = validateSolanaAddress(input.destinationWallet);
    if (!validation.valid) {
      throw new SolRampApiError(
        'Invalid Solana wallet address. Must be a valid Base58 public key.',
        400,
        'INVALID_WALLET'
      );
    }

    return this.request<OnrampOrder>('/api/v1/orders', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async getOrder(orderId: string): Promise<OnrampOrder> {
    return this.request<OnrampOrder>(
      `/api/v1/orders/${encodeURIComponent(orderId)}`
    );
  }

  async lookupOrders(query: {
    orderId?: string;
    referenceCode?: string;
    destinationWallet?: string;
    apiKey?: string;
  }): Promise<OnrampOrder[]> {
    const qs = new URLSearchParams();
    if (query.orderId) qs.set('orderId', query.orderId);
    if (query.referenceCode) qs.set('referenceCode', query.referenceCode);
    if (query.destinationWallet) qs.set('destinationWallet', query.destinationWallet);

    const headers: Record<string, string> = {};
    if (query.apiKey) {
      headers['X-SolRamp-Api-Key'] = query.apiKey;
    }

    const res = await this.request<{ orders: OnrampOrder[] }>(
      `/api/v1/orders/lookup?${qs.toString()}`,
      { headers }
    );
    return res.orders;
  }

  async listOrders(): Promise<OnrampOrder[]> {
    const res = await this.request<{ orders: OnrampOrder[] }>('/api/v1/orders');
    return res.orders;
  }

  async submitPaymentConfirmation(
    orderId: string,
    receiptReference: string
  ): Promise<OnrampOrder> {
    return this.request<OnrampOrder>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/confirm-payment`,
      {
        method: 'POST',
        body: JSON.stringify({ receiptReference }),
      }
    );
  }

  async authorizeGooglePay(params: {
    orderId: string;
    paymentMethodData: {
      type: string;
      description?: string;
      info?: {
        cardNetwork?: string;
        cardDetails?: string;
      };
      tokenizationData: {
        type: string;
        token: string;
      };
    };
  }): Promise<{
    order: OnrampOrder;
    authorization: NonNullable<OnrampOrder['googlePayAuth']>;
    environment: 'PRODUCTION';
  }> {
    return this.request('/api/v1/processors/google-pay/authorize', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async authorizePosCard(params: {
    orderId: string;
    rail: 'apple_pay' | 'credit_card' | 'prepaid_card';
    cardBrand: string;
    last4: string;
    terminalReference: string;
  }): Promise<{
    order: OnrampOrder;
    authorization: PosCardAuthorizationSummary;
  }> {
    return this.request('/api/v1/processors/pos-card/authorize', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async settleOrder(
    orderId: string,
    operatorToken: string
  ): Promise<OnrampOrder> {
    return this.request<OnrampOrder>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/settle`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorToken}`,
        },
      }
    );
  }
}
