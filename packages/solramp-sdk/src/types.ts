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
  decryptionVerified?: boolean;
  cardNetwork: string;
  cardDetails: string;
  tokenDigest: string;
  authorizedAt: string;
}

export interface PosCardAuthorizationSummary {
  authorizationId: string;
  rail: 'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct';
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

export interface DirectPaymentRailInput {
  destinationWallet: string;
  fiatAmount: number;
  fiatCurrency: FiatCurrency;
  paymentRail: PaymentRailId;
  receiptReference?: string;
  cardBrand?: string;
  last4?: string;
  terminalReference?: string;
  autoSettle?: boolean;
}

export interface DirectPaymentRailResult {
  order: OnrampOrder;
  settled: boolean;
  txSignature: string | null;
  explorerUrl: string | null;
  settlementNote: string | null;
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
  testOrSimulationAllowed: false;
  merchantId: string;
  merchantName: string;
  tokenizationType: 'DIRECT' | 'PAYMENT_GATEWAY';
  directPublicKey: string | null;
  directKeySource: 'env_secret' | 'generated_ecv2' | 'gateway' | 'unconfigured';
  directPrivateKeyConfigured: boolean;
  ecv2Ready?: boolean;
  directEndpoint?: string;
  allowedCardNetworks: string[];
  allowedAuthMethods: string[];
  gateway: string | null;
  gatewayMerchantId: string | null;
}

export interface NoApplicationOnrampProvider {
  id:
    | 'solramp_mainnet_engine'
    | 'solramp_p2p'
    | 'solana_pay'
    | 'google_pay_direct_ecv2';
  name: string;
  category:
    | 'Self-Owned Mainnet Package'
    | 'Permissionless On-Chain POS'
    | 'Direct Production Payment Key';
  requiresMerchantApplication: false;
  requiresSalesRep: false;
  usesExistingCompanyOnramp: false;
  apiKeyRequiredForDirectCheckout: boolean;
  githubUrl: string | null;
  npmPackage: string | null;
  supportedMethods: string[];
  solanaSupport: string;
  packageOrProtocol: string;
  checkoutUrl: string | null;
  notes: string;
}

export interface OwnOnrampBlueprintStep {
  stepNumber: string;
  title: string;
  packageModule: string;
  envVars: string[];
  summary: string;
  codeSnippet: string;
}

export interface GitHubPaymentServicePackage {
  id: string;
  name: string;
  githubRepo: string;
  githubUrl: string;
  packageManagerOrModule: string;
  language: string;
  license: string;
  category:
    | 'Solana Mainnet Core'
    | 'Digital Wallet SDK'
    | 'Card & POS Protocol'
    | 'Bank & Wire Messaging'
    | 'P2P Open-Source Escrow'
    | 'GitHub Open-Source Match';
  acceptedRails: Array<PaymentRailId | 'solana_pay'>;
  acceptedPaymentServices: string[];
  roleInOnramp: string;
  usesCompanyPackage: false;
  isWebsiteOnramp: false;
  source?: 'curated_oss' | 'github_search';
  topics?: string[];
  liveStars?: number | null;
  liveUpdatedAt?: string | null;
  liveDescription?: string | null;
}

export interface GitHubPackageLookupResponse {
  total: number;
  excludedCompanyOrWebsitePackages: true;
  acceptedPaymentRailsCovered: PaymentRailId[];
  packages: GitHubPaymentServicePackage[];
  liveMetadataFetched: boolean;
  githubSearchQuery?: string | null;
  excludedCompanyReposCount?: number;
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

export interface CompanyOnrampPackage {
  id: string;
  companyName: string;
  packageName: string;
  sdkOrApiType: 'REST API + SDK' | 'React / JS SDK' | 'Hosted Widget & URL';
  onboardingTier: 'self_serve_no_sales_rep' | 'application_or_kyb_required';
  requiresMerchantApplication: boolean;
  requiresSalesRep: boolean;
  supportsSolanaDirect: boolean;
  solanaAssets: string[];
  acceptedPaymentMethods: string[];
  signupUrl: string;
  docsUrl: string;
  installCommand: string | null;
  configuredOnServer: boolean;
  requiredEnvVars: string[];
  checkoutUrl: string | null;
  notes: string;
}

export interface CompanyOnrampLookupResponse {
  total: number;
  selfServeCount: number;
  kybRequiredCount: number;
  recipientWallet: string | null;
  fiatAmount: number | null;
  fiatCurrency: FiatCurrency;
  coinbaseSessionApiReady: boolean;
  packages: CompanyOnrampPackage[];
}

export interface ThirdPartyOnrampPackage {
  id: string;
  providerName: string;
  npmPackage: string;
  isInstalled: boolean;
  packageType: 'Installed Web SDK' | 'Hosted Widget API' | 'Permissionless Protocol';
  requiresMerchantApplication: false;
  requiresSalesRep: false;
  isBigCompanyOrCdp: false;
  supportsSolanaDirect: true;
  solanaAssets: string[];
  acceptedPaymentMethods: string[];
  websiteUrl: string;
  docsUrl: string;
  installCommand: string;
  directCheckoutUrl: string | null;
  supportedCurrencies: FiatCurrency[];
  notes: string;
}

export interface ThirdPartyOnrampLookupResponse {
  total: number;
  installedPackagesCount: number;
  recipientWallet: string | null;
  fiatAmount: number | null;
  fiatCurrency: FiatCurrency;
  packages: ThirdPartyOnrampPackage[];
  statusNote: string;
}

export interface CoinbaseOnrampSessionResponse {
  configured: boolean;
  sessionUrl: string | null;
  token?: string | null;
  expiresAt?: string | null;
  destinationAddress: string;
  destinationNetwork: 'solana';
  purchaseCurrency: 'SOL' | 'USDC';
  signupUrl?: string;
}

export interface StripeOnrampConfig {
  configured: boolean;
  publishableKey: string | null;
  mode: 'live' | 'test' | 'unconfigured';
  supportedNetworks: string[];
  supportedCurrencies: string[];
  docsUrl: string;
}

export interface StripeOnrampSessionResponse {
  configured: boolean;
  sessionId?: string;
  clientSecret?: string;
  status?: string;
  livemode?: boolean;
  destinationWallet: string;
  destinationNetwork: 'solana';
  cryptoCurrency: 'sol' | 'usdc';
  redirectUrl?: string;
  error?: string;
  instructions?: string;
}

export interface CreateStripeSessionParams {
  destinationWallet: string;
  cryptoCurrency?: 'sol' | 'usdc';
  fiatCurrency?: string;
  fiatAmount?: number;
}

export interface SolRampClientConfig {
  apiBaseUrl: string;
  cluster?: SolanaCluster;
  rpcUrl?: string;
}

