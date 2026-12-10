declare namespace google.payments.api {
  type Environment = 'PRODUCTION';
  type ButtonType = 'buy' | 'donate' | 'plain' | 'pay' | 'checkout' | 'book' | 'order' | 'subscribe';
  type ButtonColor = 'default' | 'black' | 'white';
  type ButtonSizeMode = 'static' | 'fill';
  type ButtonBorderType = 'default_border' | 'no_border';

  interface PaymentDataRequest {
    apiVersion: number;
    apiVersionMinor: number;
    allowedPaymentMethods: Array<Record<string, unknown>>;
    merchantInfo?: Record<string, unknown>;
    transactionInfo: Record<string, unknown>;
    [key: string]: unknown;
  }

  interface PaymentData {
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

  interface PaymentsError {
    statusCode: string;
    statusMessage?: string;
  }

  type PaymentDataChangedHandler = (
    intermediatePaymentData: Record<string, unknown>
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;

  type PaymentAuthorizedHandler = (
    paymentData: PaymentData
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
}
