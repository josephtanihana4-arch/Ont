import type { GooglePayProcessorConfig } from '@/packages/solramp-sdk/src/index';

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

interface GooglePaymentsClient {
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
}): Record<string, unknown> {
  const { config, totalPrice, currencyCode } = params;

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
      countryCode: 'US',
    },
  };
}
