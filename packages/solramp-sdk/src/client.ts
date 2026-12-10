import type {
  CoinbaseOnrampSessionResponse,
  CompanyOnrampLookupResponse,
  CreateOrderInput,
  DirectPaymentRailInput,
  DirectPaymentRailResult,
  FiatCurrency,
  GitHubPackageLookupResponse,
  GooglePayProcessorConfig,
  NoApplicationOnrampProvider,
  OnrampOrder,
  OwnOnrampBlueprintStep,
  PaymentRailId,
  PaymentRailInfo,
  PosCardAuthorizationSummary,
  QuoteResponse,
  SolRampClientConfig,
  SolanaCluster,
  SolanaNetworkHealth,
  StripeOnrampConfig,
  StripeOnrampSessionResponse,
  CreateStripeSessionParams,
  ThirdPartyOnrampLookupResponse,
  WalletInspectResult,
} from './types';
import {
  GooglePayDirectSdk,
  type GooglePayDirectPayResult,
  type GooglePayPaymentData,
  type GooglePayTokenVerificationResult,
} from './googlePay';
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
      'Self-hosted Production Google Pay Web API (ECv2 DIRECT decryption or Gateway) inside @solramp/sdk. Strictly no TEST or simulation mode.',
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
      'Self-hosted Apple Pay biometric POS rail (Safari ApplePaySession & tokenized POS trace).',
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
  readonly googlePay: GooglePayDirectSdk;

  constructor(config: SolRampClientConfig) {
    this.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, '');
    this.cluster = config.cluster ?? 'mainnet-beta';
    this.rpcUrl = config.rpcUrl;
    this.googlePay = new GooglePayDirectSdk({ apiBaseUrl: this.apiBaseUrl });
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
  }): Promise<{
    providers: NoApplicationOnrampProvider[];
    blueprintSteps: OwnOnrampBlueprintStep[];
    industryReality: string;
  }> {
    const qs = new URLSearchParams();
    if (params?.wallet) qs.set('wallet', params.wallet);
    if (params?.amount && params.amount > 0) qs.set('amount', String(params.amount));
    if (params?.currency) qs.set('currency', params.currency);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/v1/onramp-providers/no-application${suffix}`);
  }

  async lookupGitHubPaymentPackages(params?: {
    rail?: PaymentRailId | 'solana_pay' | 'all';
    q?: string;
    live?: boolean;
    searchGitHub?: boolean;
  }): Promise<GitHubPackageLookupResponse> {
    const qs = new URLSearchParams();
    if (params?.rail && params.rail !== 'all') qs.set('rail', params.rail);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.live) qs.set('live', 'true');
    if (params?.searchGitHub) qs.set('searchGitHub', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<GitHubPackageLookupResponse>(
      `/api/v1/github-packages/lookup${suffix}`
    );
  }

  async lookupCompanyOnramps(params?: {
    wallet?: string;
    amount?: number;
    currency?: FiatCurrency;
    tier?: 'all' | 'self_serve_no_sales_rep' | 'application_or_kyb_required';
    q?: string;
  }): Promise<CompanyOnrampLookupResponse> {
    const qs = new URLSearchParams();
    if (params?.wallet?.trim()) qs.set('wallet', params.wallet.trim());
    if (params?.amount && params.amount > 0) qs.set('amount', String(params.amount));
    if (params?.currency) qs.set('currency', params.currency);
    if (params?.tier && params.tier !== 'all') qs.set('tier', params.tier);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<CompanyOnrampLookupResponse>(
      `/api/v1/company-onramps/no-application${suffix}`
    );
  }

  async lookupThirdPartyOnramps(params?: {
    wallet?: string;
    amount?: number;
    currency?: FiatCurrency;
    q?: string;
  }): Promise<ThirdPartyOnrampLookupResponse> {
    const qs = new URLSearchParams();
    if (params?.wallet?.trim()) qs.set('wallet', params.wallet.trim());
    if (params?.amount && params.amount > 0) qs.set('amount', String(params.amount));
    if (params?.currency) qs.set('currency', params.currency);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<ThirdPartyOnrampLookupResponse>(
      `/api/v1/third-party-onramps/no-application${suffix}`
    );
  }

  async createCoinbaseOnrampSession(params: {
    destinationAddress: string;
    purchaseCurrency?: 'SOL' | 'USDC';
    fiatAmount?: number;
    fiatCurrency?: FiatCurrency;
  }): Promise<CoinbaseOnrampSessionResponse> {
    return this.request<CoinbaseOnrampSessionResponse>(
      '/api/v1/company-onramps/coinbase/session',
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    );
  }

  async getStripeConfig(): Promise<StripeOnrampConfig> {
    return this.request<StripeOnrampConfig>('/api/v1/stripe/config');
  }

  async createStripeOnrampSession(
    params: CreateStripeSessionParams
  ): Promise<StripeOnrampSessionResponse> {
    return this.request<StripeOnrampSessionResponse>(
      '/api/v1/stripe/crypto-onramp-session',
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    );
  }

  async verifyOrderOnChainSignature(
    orderId: string,
    txSignature: string
  ): Promise<OnrampOrder> {
    return this.request<OnrampOrder>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/verify-onchain`,
      {
        method: 'POST',
        body: JSON.stringify({ txSignature }),
      }
    );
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

  async verifyGooglePayDirectToken(params: {
    token: string;
    tokenType?: 'DIRECT' | 'PAYMENT_GATEWAY';
  }): Promise<GooglePayTokenVerificationResult> {
    return this.googlePay.verifyTokenEnvelope(params);
  }

  async payWithGooglePayDirect(params: {
    orderId?: string;
    destinationWallet?: string;
    fiatAmount?: number;
    fiatCurrency?: FiatCurrency;
    paymentMethodData: GooglePayPaymentData['paymentMethodData'];
    autoSettle?: boolean;
    operatorToken?: string | null;
  }): Promise<GooglePayDirectPayResult> {
    return this.googlePay.payDirect(params);
  }

  async authorizeGooglePay(params: {
    orderId: string;
    paymentMethodData: GooglePayPaymentData['paymentMethodData'];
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
    rail: 'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct';
    cardBrand: string;
    last4: string;
    terminalReference: string;
    autoSettle?: boolean;
    operatorToken?: string | null;
  }): Promise<{
    order: OnrampOrder;
    authorization: PosCardAuthorizationSummary;
    settled?: boolean;
    settlementNote?: string | null;
  }> {
    const headers: Record<string, string> = {};
    if (params.operatorToken) {
      headers.Authorization = `Bearer ${params.operatorToken}`;
    }
    return this.request('/api/v1/processors/pos-card/authorize', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderId: params.orderId,
        rail: params.rail,
        cardBrand: params.cardBrand,
        last4: params.last4,
        terminalReference: params.terminalReference,
        autoSettle: params.autoSettle,
      }),
    });
  }

  async submitDirectPayment(
    input: DirectPaymentRailInput,
    operatorToken?: string | null
  ): Promise<DirectPaymentRailResult> {
    const validation = validateSolanaAddress(input.destinationWallet);
    if (!validation.valid) {
      throw new SolRampApiError(
        'Invalid Solana wallet address. Must be a valid Base58 public key.',
        400,
        'INVALID_WALLET'
      );
    }
    const headers: Record<string, string> = {};
    if (operatorToken) {
      headers.Authorization = `Bearer ${operatorToken}`;
    }
    return this.request<DirectPaymentRailResult>('/api/v1/payments/direct', {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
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
