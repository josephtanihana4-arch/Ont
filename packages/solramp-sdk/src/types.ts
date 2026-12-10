export type SolanaCluster = 'devnet' | 'mainnet-beta';

export type FiatCurrency = 'USD' | 'EUR' | 'GBP';

export type PaymentRailId =
  | 'google_pay'
  | 'apple_pay'
  | 'credit_card'
  | 'prepaid_card'
  | 'bank_ach'
  | 'sepa_instant'
  | 'debit_direct'
  | 'wire_transfer'
  | 'p2p_instant';

export type OrderStatus =
  | 'awaiting_payment'
  | 'payment_submitted'
  | 'settling_onchain'
  | 'settled'
  | 'failed';

export interface PaymentRailInfo {
  id: PaymentRailId;
  name: string;
  shortLabel: string;
  settlementWindow: string;
  supportedCurrencies: FiatCurrency[];
  feePercent: number;
  flatFee: number;
  minAmount: number;
  maxAmount: number;
  description: string;
}

export interface QuoteResponse {
  fiatCurrency: FiatCurrency;
  fiatAmount: number;
  solPriceUsd: number;
  fxRateToUsd: number;
  solAmount: number;
  lamports: number;
  feeUsd: number;
  feePercent: number;
  spreadPercent: number;
  networkFeePolicy: 'treasury_sponsored';
  cluster: SolanaCluster;
  priceSource: string;
  quotedAt: string;
  expiresAt: string;
}

export interface PaymentInstructions {
  railName: string;
  referenceCode: string;
  beneficiary: string;
  accountDetails: Array<{ label: string; value: string }>;
  note: string;
}

export interface GooglePayAuthorizationSummary {
  authorizationId: string;
  environment: 'PRODUCTION';
  tokenizationType: 'DIRECT' | 'PAYMENT_GATEWAY';
  protocolVersion: string | null;
  cardNetwork: string;
  cardDetails: string;
  tokenDigest: string;
  authorizedAt: string;
}

export interface PosCardAuthorizationSummary {
  authorizationId: string;
  rail: 'apple_pay' | 'credit_card' | 'prepaid_card';
  cardBrand: string;
  last4: string;
  terminalReference: string;
  authorizedAt: string;
}

export interface OnrampOrder {
  id: string;
  referenceCode: string;
  destinationWallet: string;
  fiatCurrency: FiatCurrency;
  fiatAmount: number;
  solAmount: number;
  lamports: number;
  solPriceUsd: number;
  paymentRail: PaymentRailId;
  status: OrderStatus;
  feeUsd: number;
  feePercent: number;
  cluster: SolanaCluster;
  paymentInstructions: PaymentInstructions;
  buyerPaymentReceipt: string | null;
  googlePayAuth: GooglePayAuthorizationSummary | null;
  posCardAuth: PosCardAuthorizationSummary | null;
  txSignature: string | null;
  explorerUrl: string | null;
  slot: number | null;
  createdAt: string;
  paymentSubmittedAt: string | null;
  settledAt: string | null;
  errorMessage: string | null;
}

export interface CreateOrderInput {
  destinationWallet: string;
  fiatAmount: number;
  fiatCurrency: FiatCurrency;
  paymentRail: PaymentRailId;
}

export interface SolanaNetworkHealth {
  cluster: SolanaCluster;
  rpcEndpoint: string;
  slot: number | null;
  blockHeight: number | null;
  treasuryConfigured: boolean;
  treasurySource: 'env_secret' | 'ephemeral_devnet' | 'generated_keypair' | 'unconfigured';
  treasuryPublicKey: string | null;
  treasuryBalanceSol: number | null;
  priceUsd: number;
  priceSource: string;
  priceUpdatedAt: string;
}

export interface GeneratedTreasuryKeypair {
  publicKey: string;
  secretKeyBase58: string;
  secretKeyArray: number[];
}

export interface OnChainSignatureSummary {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: boolean;
  confirmationStatus: string | null;
  explorerUrl: string;
}

export interface WalletInspectResult {
  address: string;
  valid: boolean;
  isOnCurve: boolean;
  cluster: SolanaCluster;
  balanceSol: number | null;
  lamports: number | null;
  recentSignatures: OnChainSignatureSummary[];
  explorerUrl: string;
}

export interface GooglePayProcessorConfig {
  configured: boolean;
  environment: 'PRODUCTION' | 'DISABLED';
  merchantId: string;
  merchantName: string;
  tokenizationType: 'DIRECT' | 'PAYMENT_GATEWAY';
  directPublicKey: string | null;
  gateway: string | null;
  gatewayMerchantId: string | null;
  allowedCardNetworks: string[];
  allowedAuthMethods: string[];
}

export interface NoApplicationOnrampProvider {
  id: 'solana_pay' | 'ramp_network' | 'mt_pelerin';
  name: string;
  category: 'Permissionless On-Chain POS' | 'No-Application Consumer Checkout';
  requiresMerchantApplication: false;
  apiKeyRequiredForDirectCheckout: false;
  supportedMethods: string[];
  solanaSupport: string;
  packageOrProtocol: string;
  checkoutUrl: string | null;
  notes: string;
}

export interface WebhookEventRecord {
  id: string;
  eventType: string;
  idempotencyKey: string | null;
  orderId: string | null;
  referenceCode: string | null;
  signatureValid: boolean;
  status: 'settled' | 'idempotent_replay' | 'rejected' | 'failed';
  txSignature: string | null;
  message: string;
  receivedAt: string;
}

export interface SolRampClientConfig {
  apiBaseUrl: string;
  cluster?: SolanaCluster;
  rpcUrl?: string;
}
