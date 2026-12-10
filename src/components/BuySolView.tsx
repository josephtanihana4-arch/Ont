import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Landmark,
  Loader2,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
  Wallet,
} from 'lucide-react';
import {
  PAYMENT_RAILS,
  createSolanaPayUrl,
  isApplePayAvailable,
  isW3CPaymentRequestAvailable,
  launchW3CPaymentRequest,
  validateSolanaAddress,
  type CompanyOnrampPackage,
  type FiatCurrency,
  type GooglePayProcessorConfig,
  type OnrampOrder,
  type PaymentRailId,
  type QuoteResponse,
  type SolanaNetworkHealth,
  type WalletInspectResult,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';
import {
  buildIsReadyToPayRequest,
  createGooglePaymentsClient,
  loadGooglePayScript,
} from '@/src/lib/googlePay';
import { RampInstantSDK } from '@ramp-network/ramp-instant-sdk';
import { OnrampWebSDK } from '@onramp.money/onramp-web-sdk';

interface BuySolViewProps {
  health: SolanaNetworkHealth | null;
  activeOrder: OnrampOrder | null;
  operatorToken: string | null;
  onOrderCreated: (order: OnrampOrder) => void;
  onOrderUpdated: (order: OnrampOrder) => void;
  onRefreshHealth: () => Promise<void>;
  onNavigateToTreasury: () => void;
  onNavigateToLookup?: () => void;
  onNavigateToThirdParty?: () => void;
}

const RAIL_ICONS: Record<PaymentRailId, React.ReactNode> = {
  google_pay: <Smartphone className="w-4 h-4" />,
  apple_pay: <Smartphone className="w-4 h-4" />,
  credit_card: <CreditCard className="w-4 h-4" />,
  prepaid_card: <CreditCard className="w-4 h-4" />,
  bank_ach: <Landmark className="w-4 h-4" />,
  sepa_instant: <Building2 className="w-4 h-4" />,
  debit_direct: <CreditCard className="w-4 h-4" />,
  wire_transfer: <Building2 className="w-4 h-4" />,
  p2p_instant: <Users className="w-4 h-4" />,
};

const CARD_BRANDS_BY_RAIL: Record<
  'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct',
  string[]
> = {
  credit_card: ['Visa', 'Mastercard', 'Amex', 'Discover'],
  prepaid_card: ['Prepaid Visa', 'Prepaid Mastercard', 'Reloadable Debit'],
  debit_direct: ['Visa Debit', 'Mastercard Debit', 'Direct Debit Card'],
  apple_pay: ['Apple Pay (Visa)', 'Apple Pay (Mastercard)', 'Apple Pay (Amex)'],
};

const PRESET_AMOUNTS = [25, 100, 500, 1000];

function formatShortHash(value: string, head = 6, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export const BuySolView: React.FC<BuySolViewProps> = ({
  health,
  activeOrder,
  operatorToken,
  onOrderCreated,
  onOrderUpdated,
  onRefreshHealth,
  onNavigateToTreasury,
  onNavigateToLookup,
  onNavigateToThirdParty,
}) => {
  const [fiatCurrency, setFiatCurrency] = useState<FiatCurrency>('USD');
  const [fiatAmountStr, setFiatAmountStr] = useState<string>('100');
  const [selectedRail, setSelectedRail] = useState<PaymentRailId>('credit_card');
  const [destinationWallet, setDestinationWallet] = useState<string>('');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [walletInspect, setWalletInspect] = useState<WalletInspectResult | null>(null);
  const [walletInspecting, setWalletInspecting] = useState<boolean>(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const [creatingOrder, setCreatingOrder] = useState<boolean>(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  const [receiptRef, setReceiptRef] = useState<string>('');
  const [submittingReceipt, setSubmittingReceipt] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Direct on-chain Solana Pay recipient verification
  const [solanaPayUri, setSolanaPayUri] = useState<string | null>(null);
  const [solanaPayQr, setSolanaPayQr] = useState<string | null>(null);
  const [directTxSig, setDirectTxSig] = useState<string>('');
  const [verifyingOnChain, setVerifyingOnChain] = useState<boolean>(false);
  const [onChainVerifyError, setOnChainVerifyError] = useState<string | null>(null);

  // Self-serve company onramps
  const [companyOnramps, setCompanyOnramps] = useState<CompanyOnrampPackage[]>([]);
  const [launchingCoinbase, setLaunchingCoinbase] = useState<boolean>(false);
  const [coinbaseSessionUrl, setCoinbaseSessionUrl] = useState<string | null>(null);
  const [coinbaseError, setCoinbaseError] = useState<string | null>(null);

  // Tokenized Card / Direct Debit / Apple Pay inline POS authorization
  const [cardBrand, setCardBrand] = useState<string>('Visa');
  const [cardLast4, setCardLast4] = useState<string>('');
  const [terminalRef, setTerminalRef] = useState<string>('');
  const [authorizingCard, setAuthorizingCard] = useState<boolean>(false);
  const [cardAuthError, setCardAuthError] = useState<string | null>(null);
  const [w3cRunning, setW3cRunning] = useState<boolean>(false);

  const [googlePayConfig, setGooglePayConfig] =
    useState<GooglePayProcessorConfig | null>(null);
  const [googlePayReady, setGooglePayReady] = useState<boolean>(false);
  const [googlePayProcessing, setGooglePayProcessing] = useState<boolean>(false);
  const [googlePayError, setGooglePayError] = useState<string | null>(null);
  const [settlementNotice, setSettlementNotice] = useState<string | null>(null);
  const [settlingOrder, setSettlingOrder] = useState<boolean>(false);
  const googlePayButtonRef = useRef<HTMLDivElement | null>(null);

  const availableRails = useMemo(
    () => PAYMENT_RAILS.filter((r) => r.supportedCurrencies.includes(fiatCurrency)),
    [fiatCurrency]
  );

  useEffect(() => {
    if (!availableRails.some((r) => r.id === selectedRail) && availableRails.length > 0) {
      setSelectedRail(availableRails[0].id);
    }
  }, [availableRails, selectedRail]);

  useEffect(() => {
    solramp
      .getGooglePayConfig()
      .then((cfg) => {
        setGooglePayConfig(cfg);
        if (cfg.configured) {
          setSelectedRail((prev) => (prev === 'credit_card' ? 'google_pay' : prev));
        }
      })
      .catch(() => null);
  }, []);

  const parsedAmount = Number(fiatAmountStr);
  const localValidation = useMemo(
    () => validateSolanaAddress(destinationWallet),
    [destinationWallet]
  );

  useEffect(() => {
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      setQuoteError(null);
      try {
        const res = await solramp.getQuote({
          fiatAmount: parsedAmount,
          fiatCurrency,
        });
        if (!cancelled) setQuote(res);
      } catch (err) {
        if (!cancelled) {
          setQuoteError(err instanceof Error ? err.message : 'Unable to fetch quote.');
        }
      } finally {
        if (!cancelled) setQuoteLoading(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [parsedAmount, fiatCurrency]);

  useEffect(() => {
    const trimmed = destinationWallet.trim();
    if (!trimmed || !localValidation.valid) {
      setWalletInspect(null);
      setWalletError(
        trimmed.length > 0 ? 'Enter a valid Solana Base58 public key address.' : null
      );
      return;
    }

    let cancelled = false;
    setWalletInspecting(true);
    setWalletError(null);
    solramp
      .inspectWallet(trimmed)
      .then((res) => {
        if (!cancelled) setWalletInspect(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setWalletError(err instanceof Error ? err.message : 'Failed to inspect wallet.');
        }
      })
      .finally(() => {
        if (!cancelled) setWalletInspecting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [destinationWallet, localValidation.valid]);

  useEffect(() => {
    if (
      !activeOrder ||
      activeOrder.status === 'settled' ||
      activeOrder.status === 'failed'
    ) {
      return;
    }
    const interval = setInterval(async () => {
      try {
        const latest = await solramp.getOrder(activeOrder.id);
        onOrderUpdated(latest);
      } catch {
        // Ignore transient poll errors
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [activeOrder, onOrderUpdated]);

  useEffect(() => {
    if (
      activeOrder &&
      (activeOrder.paymentRail === 'apple_pay' ||
        activeOrder.paymentRail === 'credit_card' ||
        activeOrder.paymentRail === 'prepaid_card' ||
        activeOrder.paymentRail === 'debit_direct')
    ) {
      setCardBrand(CARD_BRANDS_BY_RAIL[activeOrder.paymentRail][0]);
      setTerminalRef(`AUTH-${activeOrder.referenceCode}`);
      setCardAuthError(null);
    }
  }, [activeOrder?.id, activeOrder?.paymentRail, activeOrder?.referenceCode]);

  // Build real @solana/pay QR code & fetch self-serve company onramp options for the active order recipient
  useEffect(() => {
    const targetWallet =
      activeOrder?.destinationWallet ||
      (localValidation.valid ? destinationWallet.trim() : '');
    const targetAmountSol = activeOrder ? activeOrder.solAmount : quote?.solAmount;
    const targetFiat = activeOrder ? activeOrder.fiatAmount : parsedAmount;
    const targetCurrency = activeOrder ? activeOrder.fiatCurrency : fiatCurrency;

    setCoinbaseSessionUrl(null);
    setCoinbaseError(null);

    if (!targetWallet) {
      setSolanaPayUri(null);
      setSolanaPayQr(null);
    } else {
      try {
        const uri = createSolanaPayUrl({
          recipient: targetWallet,
          amountSol: targetAmountSol,
          label: 'SolRamp Person Payment',
          message: activeOrder
            ? `Pay recipient (${activeOrder.referenceCode})`
            : 'Solana Person Onramp Payment',
          memo: activeOrder?.referenceCode,
        });
        setSolanaPayUri(uri);
        QRCode.toDataURL(uri, {
          width: 156,
          margin: 1,
          color: { dark: '#0f172a', light: '#ffffff' },
        })
          .then((url) => setSolanaPayQr(url))
          .catch(() => setSolanaPayQr(null));
      } catch {
        setSolanaPayUri(null);
        setSolanaPayQr(null);
      }
    }

    let cancelled = false;
    solramp
      .lookupCompanyOnramps({
        wallet: targetWallet || undefined,
        amount: Number.isFinite(targetFiat) && targetFiat > 0 ? targetFiat : undefined,
        currency: targetCurrency,
        tier: 'self_serve_no_sales_rep',
      })
      .then((res) => {
        if (!cancelled) setCompanyOnramps(res.packages);
      })
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [
    activeOrder,
    destinationWallet,
    localValidation.valid,
    quote?.solAmount,
    parsedAmount,
    fiatCurrency,
  ]);

  const handleGooglePayClick = useCallback(async () => {
    if (!activeOrder || !googlePayConfig?.configured) return;
    setGooglePayError(null);
    setSettlementNotice(null);
    setGooglePayProcessing(true);
    try {
      const result = await solramp.googlePay.executeSheetAndPay({
        config: googlePayConfig,
        orderId: activeOrder.id,
        fiatAmount: activeOrder.fiatAmount,
        fiatCurrency: activeOrder.fiatCurrency,
        referenceCode: activeOrder.referenceCode,
        autoSettle: true,
        operatorToken,
      });
      onOrderUpdated(result.order);
      if (result.settlementNote) {
        setSettlementNotice(result.settlementNote);
      }
      if (result.settled) {
        await onRefreshHealth();
      }
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'statusMessage' in err
          ? String((err as { statusMessage?: string }).statusMessage)
          : err && typeof err === 'object' && 'statusCode' in err
            ? `Google Pay (${String((err as { statusCode?: string }).statusCode)})`
            : err instanceof Error
              ? err.message
              : 'Google Pay sheet closed or unavailable.';
      setGooglePayError(msg);
    } finally {
      setGooglePayProcessing(false);
    }
  }, [activeOrder, googlePayConfig, operatorToken, onOrderUpdated, onRefreshHealth]);

  // Mount native Google Pay PRODUCTION button only when PRODUCTION merchant credentials are configured
  useEffect(() => {
    if (
      !activeOrder ||
      activeOrder.paymentRail !== 'google_pay' ||
      activeOrder.status !== 'awaiting_payment' ||
      !googlePayConfig?.configured
    ) {
      setGooglePayReady(false);
      return;
    }

    let cancelled = false;
    const container = googlePayButtonRef.current;
    if (container) container.innerHTML = '';

    loadGooglePayScript()
      .then(async () => {
        if (cancelled) return;
        const client = createGooglePaymentsClient();
        const readyRes = await client.isReadyToPay(
          buildIsReadyToPayRequest(googlePayConfig)
        );
        if (cancelled) return;
        setGooglePayReady(Boolean(readyRes.result));
        if (readyRes.result && googlePayButtonRef.current) {
          googlePayButtonRef.current.innerHTML = '';
          const btn = client.createButton({
            onClick: handleGooglePayClick,
            buttonColor: 'black',
            buttonType: 'buy',
            buttonSizeMode: 'fill',
          });
          googlePayButtonRef.current.appendChild(btn);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setGooglePayReady(false);
          setGooglePayError(
            err instanceof Error ? err.message : 'Unable to initialize Google Pay.'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeOrder, googlePayConfig, handleGooglePayClick]);

  const handleCopy = (label: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedField(label);
    setTimeout(() => setCopiedField(null), 1500);
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrderError(null);
    setGooglePayError(null);

    if (!localValidation.valid) {
      setOrderError('Enter a valid Solana recipient address before creating an order.');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setOrderError('Enter a valid positive purchase amount.');
      return;
    }

    setCreatingOrder(true);
    try {
      const order = await solramp.createOrder({
        destinationWallet: destinationWallet.trim(),
        fiatAmount: parsedAmount,
        fiatCurrency,
        paymentRail: selectedRail,
      });
      setReceiptRef('');
      onOrderCreated(order);
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : 'Failed to create onramp order.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    setOrderError(null);
    setSubmittingReceipt(true);
    try {
      const updated = await solramp.submitPaymentConfirmation(
        activeOrder.id,
        receiptRef.trim() || `PAID-${activeOrder.referenceCode}`
      );
      onOrderUpdated(updated);
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : 'Could not submit payment confirmation.'
      );
    } finally {
      setSubmittingReceipt(false);
    }
  };

  const handleAuthorizeInlineCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    if (
      activeOrder.paymentRail !== 'apple_pay' &&
      activeOrder.paymentRail !== 'credit_card' &&
      activeOrder.paymentRail !== 'prepaid_card' &&
      activeOrder.paymentRail !== 'debit_direct'
    ) {
      return;
    }
    setCardAuthError(null);
    setSettlementNotice(null);
    setAuthorizingCard(true);
    try {
      const res = await solramp.authorizePosCard({
        orderId: activeOrder.id,
        rail: activeOrder.paymentRail,
        cardBrand,
        last4: cardLast4.trim(),
        terminalReference: terminalRef.trim(),
        autoSettle: Boolean(operatorToken),
        operatorToken,
      });
      onOrderUpdated(res.order);
      if (res.settlementNote) setSettlementNotice(res.settlementNote);
      if (res.settled) await onRefreshHealth();
    } catch (err) {
      setCardAuthError(
        err instanceof Error ? err.message : 'Card authorization failed.'
      );
    } finally {
      setAuthorizingCard(false);
    }
  };

  const handleLaunchAppleOrW3CSheet = async () => {
    if (!activeOrder) return;
    setCardAuthError(null);
    setW3cRunning(true);
    try {
      const res = await launchW3CPaymentRequest({
        label: `SolRamp ${activeOrder.solAmount.toFixed(6)} SOL`,
        amount: activeOrder.fiatAmount.toFixed(2),
        currency: activeOrder.fiatCurrency,
      });
      const auth = await solramp.authorizePosCard({
        orderId: activeOrder.id,
        rail: 'apple_pay',
        cardBrand: res.methodName.includes('apple') ? 'Apple Pay' : 'Browser Wallet',
        last4: cardLast4.trim().length === 4 ? cardLast4.trim() : '0000',
        terminalReference: `W3C-${res.requestId.slice(0, 24)}`,
        autoSettle: Boolean(operatorToken),
        operatorToken,
      });
      onOrderUpdated(auth.order);
      if (auth.settled) await onRefreshHealth();
    } catch (err) {
      setCardAuthError(
        err instanceof Error
          ? err.message
          : 'Browser payment sheet unavailable.'
      );
    } finally {
      setW3cRunning(false);
    }
  };

  const handleSettleDirectFromBuy = async () => {
    if (!activeOrder || !operatorToken) return;
    setSettlingOrder(true);
    setOrderError(null);
    setSettlementNotice(null);
    try {
      const settled = await solramp.settleOrder(activeOrder.id, operatorToken);
      onOrderUpdated(settled);
      await onRefreshHealth();
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : 'On-chain SOL transfer failed.'
      );
    } finally {
      setSettlingOrder(false);
    }
  };

  const refreshActiveOrder = async () => {
    if (!activeOrder) return;
    try {
      const latest = await solramp.getOrder(activeOrder.id);
      onOrderUpdated(latest);
    } catch {
      // Ignore
    }
  };

  const handleVerifyOnChainTx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    setOnChainVerifyError(null);
    setVerifyingOnChain(true);
    try {
      const verified = await solramp.verifyOrderOnChainSignature(
        activeOrder.id,
        directTxSig.trim()
      );
      onOrderUpdated(verified);
      setDirectTxSig('');
      await onRefreshHealth();
    } catch (err) {
      setOnChainVerifyError(
        err instanceof Error ? err.message : 'Unable to verify Solana transaction signature.'
      );
    } finally {
      setVerifyingOnChain(false);
    }
  };

  const handleCreateCoinbaseSessionForOrder = async () => {
    const targetWallet =
      activeOrder?.destinationWallet ||
      (localValidation.valid ? destinationWallet.trim() : '');
    if (!targetWallet) return;
    setCoinbaseError(null);
    setLaunchingCoinbase(true);
    try {
      const session = await solramp.createCoinbaseOnrampSession({
        destinationAddress: targetWallet,
        purchaseCurrency: 'SOL',
        fiatAmount: activeOrder ? activeOrder.fiatAmount : parsedAmount,
        fiatCurrency: activeOrder ? activeOrder.fiatCurrency : fiatCurrency,
      });
      setCoinbaseSessionUrl(session.sessionUrl);
    } catch (err) {
      setCoinbaseError(
        err instanceof Error ? err.message : 'Coinbase CDP credentials not configured in .env yet.'
      );
    } finally {
      setLaunchingCoinbase(false);
    }
  };

  const activeIsCardOrApplePay =
    activeOrder?.paymentRail === 'apple_pay' ||
    activeOrder?.paymentRail === 'credit_card' ||
    activeOrder?.paymentRail === 'prepaid_card' ||
    activeOrder?.paymentRail === 'debit_direct';

  const currentRailInfo = PAYMENT_RAILS.find((r) => r.id === selectedRail)!;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Column: Zero-Fee Onramp Checkout Form */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Pay Any Person on Solana
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Zero platform fee · Direct on-chain SOL delivery or self-serve company checkout
            </p>
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            role="group"
            aria-label="Fiat currency"
          >
            {(['USD', 'EUR', 'GBP'] as FiatCurrency[]).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setFiatCurrency(curr)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  fiatCurrency === curr
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {curr}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleCreateOrder} className="p-6 space-y-6">
          {/* Amount & Live Conversion */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="fiat-amount-input"
                className="block text-sm font-medium text-slate-800 mb-2"
              >
                You Pay ({fiatCurrency})
              </label>
              <div className="relative">
                <input
                  id="fiat-amount-input"
                  type="number"
                  min={currentRailInfo.minAmount}
                  max={currentRailInfo.maxAmount}
                  step="0.01"
                  value={fiatAmountStr}
                  onChange={(e) => setFiatAmountStr(e.target.value)}
                  className="w-full h-11 px-3.5 pr-14 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono tabular-nums text-base focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
                  placeholder="100.00"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-500">
                  {fiatCurrency}
                </span>
              </div>
              <div className="flex items-center gap-2 mt-2.5">
                {PRESET_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setFiatAmountStr(String(amt))}
                    className={`px-2.5 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors whitespace-nowrap ${
                      Number(fiatAmountStr) === amt
                        ? 'border-teal-600 bg-teal-50 text-teal-800 font-medium'
                        : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900'
                    }`}
                  >
                    {amt} {fiatCurrency}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-medium text-slate-800">
                  You Receive (SOL)
                </span>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {quote ? `1 SOL = $${quote.solPriceUsd.toFixed(2)}` : 'Live rate'}
                </span>
              </div>
              <div className="h-11 px-3.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between">
                {quoteLoading ? (
                  <span className="flex items-center gap-2 text-sm text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Fetching spot quote...
                  </span>
                ) : quote ? (
                  <span className="font-mono tabular-nums text-base font-semibold text-slate-900">
                    {quote.solAmount.toFixed(6)} SOL
                  </span>
                ) : (
                  <span className="text-sm text-slate-400">0.000000 SOL</span>
                )}
                <span className="text-xs font-medium text-teal-700 whitespace-nowrap">
                  0.00% Fee
                </span>
              </div>
              {quoteError ? (
                <p className="text-xs text-red-600 mt-2 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  {quoteError}
                </p>
              ) : quote ? (
                <p className="text-xs text-slate-500 mt-2.5">
                  Source: {quote.priceSource} · Network gas sponsored by treasury
                </p>
              ) : null}
            </div>
          </div>

          <hr className="border-slate-200" />

          {/* Payment Method Selection */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-medium text-slate-800">
                Payment Method ({availableRails.length} zero-fee rails for {fiatCurrency})
              </span>
              <span className="text-xs text-slate-500">
                Direct Google Pay &amp; bank rails
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {availableRails.map((rail) => {
                const isSelected = rail.id === selectedRail;
                return (
                  <button
                    key={rail.id}
                    type="button"
                    onClick={() => setSelectedRail(rail.id)}
                    className={`text-left p-3.5 rounded-lg border transition-colors flex flex-col justify-between gap-2 ${
                      isSelected
                        ? 'border-teal-600 bg-teal-50/40'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-slate-900">
                        <span
                          className={
                            isSelected ? 'text-teal-700' : 'text-slate-500'
                          }
                        >
                          {RAIL_ICONS[rail.id]}
                        </span>
                        {rail.shortLabel}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-teal-700 font-medium whitespace-nowrap">
                        $0.00 fee
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {rail.settlementWindow} · Limits {rail.minAmount}–
                      {rail.maxAmount.toLocaleString()} {fiatCurrency}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <hr className="border-slate-200" />

          {/* Destination Solana Wallet */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label
                htmlFor="wallet-address-input"
                className="text-sm font-medium text-slate-800"
              >
                Recipient Person Solana Wallet Address
              </label>
              {health?.treasuryPublicKey && (
                <span className="text-xs text-slate-500">
                  Cluster: {health.cluster === 'mainnet-beta' ? 'Mainnet-Beta' : 'Devnet'}
                </span>
              )}
            </div>
            <div className="relative">
              <Wallet className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="wallet-address-input"
                type="text"
                value={destinationWallet}
                onChange={(e) => setDestinationWallet(e.target.value)}
                placeholder="Paste recipient person's Phantom, Solflare, or Backpack public key..."
                className="w-full h-11 pl-10 pr-4 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-teal-600"
              />
            </div>

            {walletError && (
              <p className="mt-2 text-xs text-red-600 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {walletError}
              </p>
            )}

            {walletInspecting && (
              <p className="mt-2 text-xs text-slate-500 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Querying Solana RPC for account balance and signatures...
              </p>
            )}

            {walletInspect && walletInspect.valid && (
              <div className="mt-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-900">
                    <CheckCircle2 className="w-3.5 h-3.5 text-teal-700" />
                    Valid Solana Public Key
                    <span className="text-slate-400">·</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      Balance: {walletInspect.balanceSol?.toFixed(6) ?? '0.000000'} SOL
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    {walletInspect.recentSignatures.length} recent on-chain transactions found
                  </p>
                </div>
                <a
                  href={walletInspect.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-medium text-teal-700 hover:text-teal-800 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  View on Explorer
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>

          {/* Transparent Fee Breakdown */}
          <div className="pt-1 space-y-2 text-sm">
            <div className="flex items-center justify-between text-slate-600">
              <span>SolRamp Platform Fee</span>
              <span className="font-mono tabular-nums text-slate-900">$0.00 (0.00%)</span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Solana Network Fee</span>
              <span className="font-mono tabular-nums text-slate-900">
                Sponsored by Treasury
              </span>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-slate-200 font-medium text-slate-900">
              <span>Exact On-Chain Delivery</span>
              <span className="font-mono tabular-nums">
                {quote ? `${quote.solAmount.toFixed(6)} SOL` : '—'}
              </span>
            </div>
          </div>

          {orderError && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{orderError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={creatingOrder || !localValidation.valid || !quote}
            className="w-full h-11 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            {creatingOrder ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Creating Zero-Fee Order...
              </>
            ) : (
              <>
                Create Zero-Fee Purchase Order
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      </div>

      {/* Right Column: Active Order Instructions, Google Pay & Real On-Chain Settlement */}
      <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Order &amp; Settlement Tracker
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Google Pay processor, clearing instructions &amp; Solana confirmation
            </p>
          </div>
          {activeOrder && (
            <button
              type="button"
              onClick={refreshActiveOrder}
              className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300 transition-colors"
              title="Refresh order status"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          )}
        </div>

        {!activeOrder ? (
          <div className="p-8 text-center space-y-3">
            <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              No Active Purchase Order
            </h3>
            <p className="text-sm text-slate-600 max-w-sm mx-auto leading-relaxed">
              Enter your desired amount, select Google Pay or any bank rail, and paste your
              Solana wallet address to generate direct settlement instructions.
            </p>
          </div>
        ) : (
          <div className="p-6 space-y-5">
            {/* Order Status Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
              <div>
                <p className="text-xs text-slate-500 font-mono">
                  {activeOrder.id} · Ref {activeOrder.referenceCode}
                </p>
                <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                  {activeOrder.solAmount.toFixed(6)} SOL
                  <span className="text-sm font-normal text-slate-500 ml-2">
                    for {activeOrder.fiatAmount.toFixed(2)} {activeOrder.fiatCurrency}
                  </span>
                </p>
              </div>
              <OrderStatusText status={activeOrder.status} />
            </div>

            {/* Recipient Summary */}
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">Destination Wallet</span>
                <span className="font-mono text-slate-900">
                  {formatShortHash(activeOrder.destinationWallet, 8, 8)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">Payment Rail</span>
                <span className="text-slate-900 font-medium">
                  {activeOrder.paymentInstructions.railName}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-500">Platform Fee</span>
                <span className="font-mono tabular-nums text-teal-700 font-medium">
                  0.00% ($0.00)
                </span>
              </div>
            </div>

            {/* Google Pay Production Sheet or No-Application Consumer Checkout */}
            {activeOrder.paymentRail === 'google_pay' &&
              activeOrder.status === 'awaiting_payment' && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                  {googlePayConfig?.configured ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Google Pay Web Processor (PRODUCTION)
                        </span>
                        <span className="text-xs font-mono text-slate-600">
                          {googlePayConfig.tokenizationType}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Live Google Pay PRODUCTION sheet. Authorizes your card token for direct acquiring capture.
                      </p>

                      <div ref={googlePayButtonRef} className="min-h-[44px]" />

                      {!googlePayReady && (
                        <button
                          type="button"
                          onClick={handleGooglePayClick}
                          disabled={googlePayProcessing}
                          className="w-full h-11 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-2"
                        >
                          {googlePayProcessing ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Opening Google Pay...
                            </>
                          ) : (
                            'Authorize with Google Pay'
                          )}
                        </button>
                      )}

                      {googlePayError && (
                        <p className="text-xs text-red-600 flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{googlePayError}</span>
                        </p>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Google Pay Merchant ID Setup
                        </span>
                        <span className="text-xs font-mono text-teal-700 font-medium">
                          Use Card, Bank or @solana/pay Now
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        To render the native Google Pay sheet, add <code className="font-mono">GOOGLE_PAY_ENVIRONMENT=PRODUCTION</code> and <code className="font-mono">GOOGLE_PAY_MERCHANT_ID</code> in server Secrets. Or pay this recipient immediately via <code className="font-mono">@solana/pay</code> below, Coinbase CDP Onramp, or Credit Card / Bank Transfer on the left.
                      </p>
                      <button
                        type="button"
                        onClick={() => setSelectedRail('credit_card')}
                        className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
                      >
                        Switch Default Rail to Credit Card
                      </button>
                    </>
                  )}
                </div>
              )}

            {/* Google Pay Authorization Token Summary */}
            {activeOrder.googlePayAuth && (
              <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">
                    Google Pay Token Authorized
                  </span>
                  <span className="font-mono text-slate-600">
                    {activeOrder.googlePayAuth.authorizationId}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Card &amp; Protocol</span>
                  <span className="font-mono text-slate-900">
                    {activeOrder.googlePayAuth.cardNetwork} ••••{' '}
                    {activeOrder.googlePayAuth.cardDetails} ·{' '}
                    {activeOrder.googlePayAuth.protocolVersion ||
                      activeOrder.googlePayAuth.tokenizationType}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Token SHA-256 Digest</span>
                  <span className="font-mono text-slate-900">
                    {activeOrder.googlePayAuth.tokenDigest}...
                  </span>
                </div>
              </div>
            )}

            {/* POS Card / Apple Pay Authorization Summary */}
            {activeOrder.posCardAuth && (
              <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">
                    POS Payment Authorized
                  </span>
                  <span className="font-mono text-slate-600">
                    {activeOrder.posCardAuth.authorizationId}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Card Brand &amp; Suffix</span>
                  <span className="font-mono text-slate-900">
                    {activeOrder.posCardAuth.cardBrand} ••••{' '}
                    {activeOrder.posCardAuth.last4}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>POS Approval Trace</span>
                  <span className="font-mono text-slate-900">
                    {activeOrder.posCardAuth.terminalReference}
                  </span>
                </div>
              </div>
            )}

            {/* Tokenized Card / Direct Debit / Apple Pay Inline Checkout */}
            {activeIsCardOrApplePay && activeOrder.status === 'awaiting_payment' && (
              <form
                onSubmit={handleAuthorizeInlineCard}
                className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    {activeOrder.paymentRail === 'apple_pay'
                      ? 'Apple Pay & W3C Wallet Authorization'
                      : `${activeOrder.paymentInstructions.railName} Authorization`}
                  </span>
                  {activeOrder.paymentRail === 'apple_pay' && (
                    <span className="text-[11px] font-mono text-slate-600">
                      {isApplePayAvailable()
                        ? 'ApplePaySession Ready'
                        : isW3CPaymentRequestAvailable()
                          ? 'W3C PaymentRequest Ready'
                          : 'POS Trace'}
                    </span>
                  )}
                </div>

                {activeOrder.paymentRail === 'apple_pay' && (
                  <button
                    type="button"
                    onClick={handleLaunchAppleOrW3CSheet}
                    disabled={w3cRunning}
                    className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-2"
                  >
                    {w3cRunning ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Opening Apple Pay / W3C Sheet...
                      </>
                    ) : (
                      'Launch Native Apple Pay / W3C Payment Sheet'
                    )}
                  </button>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Card Network
                    </label>
                    <select
                      value={cardBrand}
                      onChange={(e) => setCardBrand(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      {CARD_BRANDS_BY_RAIL[
                        activeOrder.paymentRail as
                          | 'apple_pay'
                          | 'credit_card'
                          | 'prepaid_card'
                          | 'debit_direct'
                      ].map((brand) => (
                        <option key={brand} value={brand}>
                          {brand}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Card Last 4 Digits
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      pattern="\d{4}"
                      required
                      value={cardLast4}
                      onChange={(e) =>
                        setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))
                      }
                      placeholder="4242"
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Processor Approval / 3DS Trace Code
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={terminalRef}
                    onChange={(e) => setTerminalRef(e.target.value)}
                    placeholder={`AUTH-${activeOrder.referenceCode}`}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                  />
                </div>

                {cardAuthError && (
                  <p className="text-xs text-red-600 flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{cardAuthError}</span>
                  </p>
                )}

                <button
                  type="submit"
                  disabled={authorizingCard}
                  className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-2"
                >
                  {authorizingCard ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Authorizing Card Payment...
                    </>
                  ) : (
                    'Authorize Tokenized Card Payment'
                  )}
                </button>
              </form>
            )}

            {/* Bank / Wire / P2P Payment Instructions */}
            {activeOrder.status !== 'settled' &&
              activeOrder.paymentRail !== 'google_pay' &&
              !activeIsCardOrApplePay && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Direct Payment Instructions
                    </span>
                    <span className="text-xs font-mono text-slate-500">
                      {activeOrder.paymentInstructions.beneficiary}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-200">
                    {activeOrder.paymentInstructions.accountDetails.map((row) => (
                      <div
                        key={row.label}
                        className="py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="text-slate-500">{row.label}</span>
                        <button
                          type="button"
                          onClick={() => handleCopy(row.label, row.value)}
                          className="font-mono text-slate-900 hover:text-teal-700 inline-flex items-center gap-1.5 text-right"
                        >
                          {row.value}
                          <Copy className="w-3 h-3 text-slate-400" />
                        </button>
                      </div>
                    ))}
                  </div>
                  {copiedField && (
                    <p className="text-xs text-teal-700">
                      Copied {copiedField} to clipboard.
                    </p>
                  )}
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {activeOrder.paymentInstructions.note}
                  </p>
                </div>
              )}

            {/* Buyer Confirms Bank / Wire / P2P Reference */}
            {activeOrder.status === 'awaiting_payment' && !activeIsCardOrApplePay && (
              <form onSubmit={handleConfirmPayment} className="space-y-3">
                <label
                  htmlFor="receipt-ref-input"
                  className="block text-xs font-medium text-slate-800"
                >
                  {activeOrder.paymentRail === 'google_pay'
                    ? 'Or Submit Manual Processor Trace Reference'
                    : 'Submit Payment Trace / Bank Receipt Reference'}
                </label>
                <div className="flex gap-2">
                  <input
                    id="receipt-ref-input"
                    type="text"
                    value={receiptRef}
                    onChange={(e) => setReceiptRef(e.target.value)}
                    placeholder={`e.g. TRACE-${activeOrder.referenceCode}`}
                    className="flex-1 h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                  <button
                    type="submit"
                    disabled={submittingReceipt}
                    className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
                  >
                    {submittingReceipt ? 'Submitting...' : 'Confirm Sent'}
                  </button>
                </div>
              </form>
            )}

            {/* Ready for On-Chain Settlement */}
            {(activeOrder.status === 'payment_submitted' ||
              activeOrder.status === 'failed') && (
              <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-slate-900">
                      {activeOrder.status === 'failed'
                        ? 'Settlement Attempt Failed'
                        : 'Payment Authorized — Ready for Webhook or Treasury Settlement'}
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {activeOrder.errorMessage ||
                        settlementNotice ||
                        `Receipt "${activeOrder.buyerPaymentReceipt}" recorded. Settle directly from Treasury or dispatch a signed confirmation webhook.`}
                    </p>
                  </div>
                </div>
                {operatorToken ? (
                  <button
                    type="button"
                    onClick={handleSettleDirectFromBuy}
                    disabled={settlingOrder || !health?.treasuryConfigured}
                    className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    {settlingOrder ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Sending SOL On-Chain...
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        Settle On-Chain Now ({activeOrder.solAmount.toFixed(6)} SOL)
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onNavigateToTreasury}
                    className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    Open Treasury &amp; Settle On-Chain
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* Settled On Solana Blockchain */}
            {activeOrder.status === 'settled' && activeOrder.txSignature && (
              <div className="p-4 rounded-lg border border-teal-200 bg-teal-50/50 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-teal-900">
                  <CheckCircle2 className="w-4 h-4 text-teal-700" />
                  Settled on Solana{' '}
                  {activeOrder.cluster === 'mainnet-beta' ? 'Mainnet-Beta' : 'Devnet'}
                </div>
                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-600">Transaction Signature</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('Signature', activeOrder.txSignature!)}
                      className="font-mono text-slate-900 hover:text-teal-700 inline-flex items-center gap-1"
                    >
                      {formatShortHash(activeOrder.txSignature, 10, 10)}
                      <Copy className="w-3 h-3 text-slate-400" />
                    </button>
                  </div>
                  {activeOrder.slot && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600">Confirmed Slot</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {activeOrder.slot.toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>
                {activeOrder.explorerUrl && (
                  <a
                    href={activeOrder.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    Verify Real Transaction on Solana Explorer
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}

            {/* Direct @solana/pay Person Payment & Self-Serve Company Onramp Checkout */}
            {activeOrder.status !== 'settled' && (
              <div className="p-4 rounded-lg border border-slate-200 bg-white space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5 text-teal-700" />
                    Pay Person Directly On-Chain (@solana/pay)
                  </span>
                  <span className="text-[11px] font-mono text-teal-700">
                    Zero KYB
                  </span>
                </div>

                {solanaPayQr && solanaPayUri && (
                  <div className="flex items-center gap-3">
                    <img
                      src={solanaPayQr}
                      alt="Recipient Solana Pay QR"
                      className="w-24 h-24 rounded-lg border border-slate-200 shrink-0"
                    />
                    <div className="space-y-1.5 min-w-0">
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Scan with Phantom, Solflare, or Backpack to pay{' '}
                        <span className="font-mono text-slate-900">
                          {activeOrder.solAmount.toFixed(6)} SOL
                        </span>{' '}
                        directly to this recipient.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <a
                          href={solanaPayUri}
                          className="h-7 px-2.5 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          Open Wallet App
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopy('Solana Pay URI', solanaPayUri)}
                          className="h-7 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-medium"
                        >
                          Copy URI
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <form onSubmit={handleVerifyOnChainTx} className="space-y-2 pt-2 border-t border-slate-100">
                  <label className="block text-[11px] font-medium text-slate-700">
                    Verify Real On-Chain Signature (Marks Order Settled via RPC)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={directTxSig}
                      onChange={(e) => setDirectTxSig(e.target.value)}
                      placeholder="Paste Base58 Solana tx signature..."
                      className="flex-1 h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-mono text-slate-900"
                    />
                    <button
                      type="submit"
                      disabled={verifyingOnChain || directTxSig.trim().length < 32}
                      className="h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium whitespace-nowrap"
                    >
                      {verifyingOnChain ? 'Checking...' : 'Verify Tx'}
                    </button>
                  </div>
                  {onChainVerifyError && (
                    <p className="text-[11px] text-red-600">{onChainVerifyError}</p>
                  )}
                </form>

                {/* Installed Third-Party Onramps (No Application / No Sales Rep) */}
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-900">
                      Installed Third-Party Onramps (Pay Recipient Now)
                    </span>
                    {onNavigateToThirdParty && (
                      <button
                        type="button"
                        onClick={onNavigateToThirdParty}
                        className="text-[11px] font-medium text-teal-700 hover:text-teal-800"
                      >
                        Third-Party Desk →
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetWallet =
                          activeOrder.destinationWallet || destinationWallet.trim();
                        try {
                          const widget = new RampInstantSDK({
                            hostAppName: 'SolRamp',
                            hostApiKey: '',
                            url: 'https://app.ramp.network',
                            hostLogoUrl:
                              'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png',
                            swapAsset: 'SOLANA_SOL',
                            userAddress: targetWallet,
                            fiatCurrency: activeOrder.fiatCurrency,
                            fiatValue: String(activeOrder.fiatAmount),
                          });
                          widget.show();
                        } catch (err) {
                          setOrderError(
                            err instanceof Error ? err.message : 'Unable to launch Ramp Network SDK.'
                          );
                        }
                      }}
                      className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      Run Ramp Network SDK (Installed)
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        const targetWallet =
                          activeOrder.destinationWallet || destinationWallet.trim();
                        try {
                          const sdk = new OnrampWebSDK({
                            appId: 1,
                            walletAddress: targetWallet,
                            coinCode: 'SOL',
                            network: 'solana',
                            fiatAmount: activeOrder.fiatAmount,
                          });
                          await sdk.show();
                        } catch (err) {
                          setOrderError(
                            err instanceof Error ? err.message : 'Unable to launch Onramp.money SDK.'
                          );
                        }
                      }}
                      className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      Run Onramp.money SDK (Installed)
                    </button>

                    <a
                      href={`https://buy.onramper.com?apiKey=pk_prod_01HETEQF46GSK6BS5JWKDF31BT&defaultCrypto=SOL&wallets=SOL:${activeOrder.destinationWallet}&networkWallets=SOLANA:${activeOrder.destinationWallet}&defaultFiat=${activeOrder.fiatCurrency}&defaultAmount=${activeOrder.fiatAmount}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-medium inline-flex items-center gap-1"
                    >
                      Pay via Onramper
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    <a
                      href={`https://changenow.io/exchange?from=${activeOrder.fiatCurrency.toLowerCase()}&to=sol&amount=${activeOrder.fiatAmount}&recipientAddress=${activeOrder.destinationWallet}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-medium inline-flex items-center gap-1"
                    >
                      Pay via ChangeNOW
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const OrderStatusText: React.FC<{ status: OnrampOrder['status'] }> = ({
  status,
}) => {
  switch (status) {
    case 'settled':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Settled On-Chain
        </span>
      );
    case 'settling_onchain':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Broadcasting SOL
        </span>
      );
    case 'payment_submitted':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5" />
          Ready to Settle
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5" />
          Settlement Failed
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5" />
          Awaiting Payment
        </span>
      );
  }
};
