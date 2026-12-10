import type {
  FiatCurrency,
  GooglePayAuthorizationSummary,
  GooglePayProcessorConfig,
  OnrampOrder,
} from './types';

export interface GooglePayPaymentData {
  apiVersion: number;
  apiVersionMinor: number;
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
}

export interface GooglePayDirectPayResult {
  order: OnrampOrder;
  authorization: GooglePayAuthorizationSummary;
  environment: 'PRODUCTION';
  decryptionVerified: boolean;
  settled: boolean;
  txSignature: string | null;
  explorerUrl: string | null;
  settlementNote: string | null;
}

export interface GooglePayTokenVerificationResult {
  protocolVersion: string;
  envelopeValid: boolean;
  decryptionVerified: boolean;
  decryptedMessageSummary: {
    paymentMethod?: string;
    authMethod?: string;
    cardNetwork?: string;
    expirationMonth?: number;
    expirationYear?: number;
  } | null;
}

export interface GooglePaymentsClient {
  isReadyToPay(request: Record<string, unknown>): Promise<{ result: boolean }>;
  createButton(options: {
    onClick: () => void;
    buttonColor?: 'default' | 'black' | 'white';
    buttonType?: 'buy' | 'pay' | 'plain' | 'checkout';
    buttonSizeMode?: 'static' | 'fill';
  }): HTMLElement;
  loadPaymentData(request: Record<string, unknown>): Promise<GooglePayPaymentData>;
}

declare global {
  interface Window {
    google?: {
      payments?: {
        api?: {
          PaymentsClient: new (opts: {
            environment: 'PRODUCTION';
          }) => GooglePaymentsClient;
        };
      };
    };
  }
}

let scriptLoadPromise: Promise<void> | null = null;

export function loadGooglePayScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Pay requires a browser environment.'));
  }
  if (window.google?.payments?.api?.PaymentsClient) {
    return Promise.resolve();
  }
  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://pay.google.com/gp/p/js/pay.js"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Failed to load Google Pay pay.js script.')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://pay.google.com/gp/p/js/pay.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Unable to load Google Pay Web SDK.'));
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

export function createGooglePaymentsClient(): GooglePaymentsClient {
  const Ctor = window.google?.payments?.api?.PaymentsClient;
  if (!Ctor) {
    throw new Error('Google Pay Web SDK is not loaded.');
  }
  return new Ctor({ environment: 'PRODUCTION' });
}

export function buildIsReadyToPayRequest(
  config: GooglePayProcessorConfig
): Record<string, unknown> {
  return {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: [
      {
        type: 'CARD',
        parameters: {
          allowedAuthMethods: config.allowedAuthMethods,
          allowedCardNetworks: config.allowedCardNetworks,
        },
      },
    ],
  };
}

export function buildPaymentDataRequest(params: {
  config: GooglePayProcessorConfig;
  totalPrice: string;
  currencyCode: string;
  referenceCode: string;
  countryCode?: string;
}): Record<string, unknown> {
  const { config, totalPrice, currencyCode, countryCode } = params;

  const tokenizationSpecification =
    config.tokenizationType === 'PAYMENT_GATEWAY' &&
    config.gateway &&
    config.gatewayMerchantId
      ? {
          type: 'PAYMENT_GATEWAY',
          parameters: {
            gateway: config.gateway,
            gatewayMerchantId: config.gatewayMerchantId,
          },
        }
      : {
          type: 'DIRECT',
          parameters: {
            protocolVersion: 'ECv2',
            publicKey: config.directPublicKey || '',
          },
        };

  return {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: [
      {
        type: 'CARD',
        parameters: {
          allowedAuthMethods: config.allowedAuthMethods,
          allowedCardNetworks: config.allowedCardNetworks,
        },
        tokenizationSpecification,
      },
    ],
    merchantInfo: {
      ...(config.merchantId ? { merchantId: config.merchantId } : {}),
      merchantName: config.merchantName,
    },
    transactionInfo: {
      totalPriceStatus: 'FINAL',
      totalPrice,
      currencyCode,
      countryCode: countryCode || 'US',
    },
  };
}

export function isApplePayAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    ApplePaySession?: { canMakePayments?: () => boolean };
  };
  try {
    return Boolean(win.ApplePaySession?.canMakePayments?.());
  } catch {
    return false;
  }
}

export function isW3CPaymentRequestAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof window.PaymentRequest === 'function';
}

export async function launchW3CPaymentRequest(params: {
  label: string;
  amount: string;
  currency: FiatCurrency;
  merchantCountry?: string;
}): Promise<{
  methodName: string;
  requestId: string;
  detailsSummary: string;
}> {
  if (typeof window === 'undefined' || typeof window.PaymentRequest !== 'function') {
    throw new Error('W3C PaymentRequest API is not supported in this browser.');
  }

  const methods: PaymentMethodData[] = [
    {
      supportedMethods: 'https://apple.com/apple-pay',
      data: {
        version: 3,
        merchantIdentifier: 'merchant.solramp.direct',
        merchantCapabilities: ['supports3DS'],
        supportedNetworks: ['visa', 'masterCard', 'amex', 'discover'],
        countryCode: params.merchantCountry || 'US',
      },
    },
    {
      supportedMethods: 'basic-card',
      data: {
        supportedNetworks: ['visa', 'mastercard', 'amex', 'discover'],
      },
    },
  ];

  const details: PaymentDetailsInit = {
    total: {
      label: params.label,
      amount: {
        currency: params.currency,
        value: params.amount,
      },
    },
  };

  let request: PaymentRequest;
  try {
    request = new window.PaymentRequest(methods, details);
  } catch {
    // Fallback to standard Apple Pay PaymentMethodData only if basic-card is deprecated
    request = new window.PaymentRequest([methods[0]], details);
  }

  const canPay = await request.canMakePayment().catch(() => false);
  if (!canPay) {
    throw new Error(
      'Native Apple Pay / browser wallet sheet is not enrolled in this browser. Use the tokenized POS trace form below.'
    );
  }

  const response = await request.show();
  await response.complete('success').catch(() => undefined);

  return {
    methodName: response.methodName,
    requestId: response.requestId || `w3c_${Date.now()}`,
    detailsSummary: JSON.stringify(response.details || {}).slice(0, 120),
  };
}

/**
 * Self-owned Google Pay PRODUCTION Direct SDK inside @solramp/sdk.
 * Handles pay.js loading, PRODUCTION ECv2 PaymentDataRequest construction,
 * and direct backend payment submission + ECv2 verification.
 */
export class GooglePayDirectSdk {
  private readonly apiBaseUrl: string;

  constructor(config: { apiBaseUrl: string }) {
    this.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, '');
  }

  async getConfig(): Promise<GooglePayProcessorConfig> {
    const res = await fetch(`${this.apiBaseUrl}/api/v1/google-pay/config`);
    if (!res.ok) {
      throw new Error(`Failed to fetch Google Pay configuration (${res.status}).`);
    }
    return (await res.json()) as GooglePayProcessorConfig;
  }

  async verifyTokenEnvelope(params: {
    token: string;
    tokenType?: 'DIRECT' | 'PAYMENT_GATEWAY';
  }): Promise<GooglePayTokenVerificationResult> {
    const res = await fetch(`${this.apiBaseUrl}/api/v1/google-pay/direct/verify-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as GooglePayTokenVerificationResult & {
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `ECv2 token verification failed (${res.status}).`);
    }
    return data;
  }

  async payDirect(params: {
    orderId?: string;
    destinationWallet?: string;
    fiatAmount?: number;
    fiatCurrency?: FiatCurrency;
    paymentMethodData: GooglePayPaymentData['paymentMethodData'];
    autoSettle?: boolean;
    operatorToken?: string | null;
  }): Promise<GooglePayDirectPayResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (params.operatorToken) {
      headers.Authorization = `Bearer ${params.operatorToken}`;
    }

    const res = await fetch(`${this.apiBaseUrl}/api/v1/google-pay/direct/pay`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orderId: params.orderId,
        destinationWallet: params.destinationWallet,
        fiatAmount: params.fiatAmount,
        fiatCurrency: params.fiatCurrency,
        paymentMethodData: params.paymentMethodData,
        autoSettle: params.autoSettle ?? true,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as GooglePayDirectPayResult & {
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `Google Pay direct payment failed (${res.status}).`);
    }
    return data;
  }

  async executeSheetAndPay(params: {
    config: GooglePayProcessorConfig;
    orderId?: string;
    destinationWallet?: string;
    fiatAmount: number;
    fiatCurrency: FiatCurrency;
    referenceCode: string;
    autoSettle?: boolean;
    operatorToken?: string | null;
  }): Promise<GooglePayDirectPayResult> {
    if (!params.config.configured) {
      throw new Error(
        'Google Pay PRODUCTION credentials are not configured on this server.'
      );
    }

    await loadGooglePayScript();
    const client = createGooglePaymentsClient();
    const req = buildPaymentDataRequest({
      config: params.config,
      totalPrice: params.fiatAmount.toFixed(2),
      currencyCode: params.fiatCurrency,
      referenceCode: params.referenceCode,
    });
    const paymentData = await client.loadPaymentData(req);

    return this.payDirect({
      orderId: params.orderId,
      destinationWallet: params.destinationWallet,
      fiatAmount: params.fiatAmount,
      fiatCurrency: params.fiatCurrency,
      paymentMethodData: paymentData.paymentMethodData,
      autoSettle: params.autoSettle,
      operatorToken: params.operatorToken,
    });
  }
}
