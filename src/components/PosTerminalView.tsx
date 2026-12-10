import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Delete,
  ExternalLink,
  Loader2,
  QrCode,
  Send,
  ShieldCheck,
  Smartphone,
  Wallet,
} from 'lucide-react';
import {
  PAYMENT_RAILS,
  createSolanaPayUrl,
  isApplePayAvailable,
  isW3CPaymentRequestAvailable,
  launchW3CPaymentRequest,
  validateSolanaAddress,
  type FiatCurrency,
  type GooglePayProcessorConfig,
  type NoApplicationOnrampProvider,
  type OnrampOrder,
  type PaymentRailId,
  type QuoteResponse,
  type SolanaNetworkHealth,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';
import {
  buildIsReadyToPayRequest,
  createGooglePaymentsClient,
  loadGooglePayScript,
} from '@/src/lib/googlePay';
import { OrderStatusText } from '@/src/components/BuySolView';

interface PosTerminalViewProps {
  health: SolanaNetworkHealth | null;
  activeOrder: OnrampOrder | null;
  operatorToken: string | null;
  onOrderCreated: (order: OnrampOrder) => void;
  onOrderUpdated: (order: OnrampOrder) => void;
  onRefreshHealth: () => Promise<void>;
  onNavigateToTreasury: () => void;
}

type PosTenderRail =
  | 'google_pay'
  | 'credit_card'
  | 'prepaid_card'
  | 'debit_direct'
  | 'apple_pay';

const POS_TENDER_META: Array<{
  id: PosTenderRail;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'google_pay',
    label: 'Google Pay',
    subtitle: 'pay.js PRODUCTION ECv2 Direct',
    icon: <Smartphone className="w-4 h-4" />,
  },
  {
    id: 'credit_card',
    label: 'Credit Card',
    subtitle: 'Visa, Mastercard, Amex, Discover',
    icon: <CreditCard className="w-4 h-4" />,
  },
  {
    id: 'prepaid_card',
    label: 'Prepaid Card',
    subtitle: 'Prepaid Visa / Mastercard POS',
    icon: <CreditCard className="w-4 h-4" />,
  },
  {
    id: 'debit_direct',
    label: 'Direct Debit',
    subtitle: 'Visa / Mastercard Direct Debit POS',
    icon: <CreditCard className="w-4 h-4" />,
  },
  {
    id: 'apple_pay',
    label: 'Apple Pay',
    subtitle: 'Safari ApplePaySession / W3C Sheet',
    icon: <Smartphone className="w-4 h-4" />,
  },
];

const QUICK_POS_AMOUNTS = ['25', '50', '100', '250', '500'];

const CARD_BRANDS_BY_RAIL: Record<
  'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct',
  string[]
> = {
  credit_card: ['Visa', 'Mastercard', 'Amex', 'Discover'],
  prepaid_card: ['Prepaid Visa', 'Prepaid Mastercard', 'Reloadable Debit'],
  debit_direct: ['Visa Debit', 'Mastercard Debit', 'Direct Debit Card'],
  apple_pay: ['Apple Pay (Visa)', 'Apple Pay (Mastercard)', 'Apple Pay (Amex)'],
};

export const PosTerminalView: React.FC<PosTerminalViewProps> = ({
  health,
  activeOrder,
  operatorToken,
  onOrderCreated,
  onOrderUpdated,
  onRefreshHealth,
  onNavigateToTreasury,
}) => {
  const [fiatCurrency, setFiatCurrency] = useState<FiatCurrency>('USD');
  const [amountStr, setAmountStr] = useState<string>('50');
  const [selectedTender, setSelectedTender] = useState<PosTenderRail>('credit_card');
  const [recipientWallet, setRecipientWallet] = useState<string>('');

  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [posError, setPosError] = useState<string | null>(null);

  // Google Pay state
  const [googlePayConfig, setGooglePayConfig] =
    useState<GooglePayProcessorConfig | null>(null);
  const [googlePayReady, setGooglePayReady] = useState(false);
  const [googlePayProcessing, setGooglePayProcessing] = useState(false);
  const [googlePayError, setGooglePayError] = useState<string | null>(null);
  const googlePayButtonRef = useRef<HTMLDivElement | null>(null);

  // Tokenized POS Card / Apple Pay authorization form
  const [cardBrand, setCardBrand] = useState<string>('Visa');
  const [cardLast4, setCardLast4] = useState<string>('');
  const [terminalReference, setTerminalReference] = useState<string>('');
  const [authorizingCard, setAuthorizingCard] = useState(false);
  const [cardAuthError, setCardAuthError] = useState<string | null>(null);
  const [w3cRunning, setW3cRunning] = useState(false);

  // Solana Pay QR Code
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [solanaPayUri, setSolanaPayUri] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  // Settlement
  const [settling, setSettling] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);

  // No-Application Onramp & POS Providers
  const [noAppProviders, setNoAppProviders] = useState<NoApplicationOnrampProvider[]>([]);
  const [providerRealityNote, setProviderRealityNote] = useState<string | null>(null);

  const parsedAmount = Number(amountStr);
  const walletValidation = useMemo(
    () => validateSolanaAddress(recipientWallet),
    [recipientWallet]
  );

  const applePaySupported = useMemo(() => isApplePayAvailable(), []);
  const w3cSupported = useMemo(() => isW3CPaymentRequestAvailable(), []);

  useEffect(() => {
    solramp
      .getGooglePayConfig()
      .then((cfg) => {
        setGooglePayConfig(cfg);
        if (cfg.configured) {
          setSelectedTender((prev) => (prev === 'credit_card' ? 'google_pay' : prev));
        }
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      try {
        const res = await solramp.getQuote({
          fiatAmount: parsedAmount,
          fiatCurrency,
        });
        if (!cancelled) setQuote(res);
      } catch {
        if (!cancelled) setQuote(null);
      } finally {
        if (!cancelled) setQuoteLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [parsedAmount, fiatCurrency]);

  useEffect(() => {
    let cancelled = false;
    solramp
      .listNoApplicationProviders({
        wallet: walletValidation.valid ? recipientWallet.trim() : undefined,
        amount: Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : undefined,
        currency: fiatCurrency,
      })
      .then((res) => {
        if (!cancelled) {
          setNoAppProviders(res.providers);
          setProviderRealityNote(res.industryReality);
        }
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [recipientWallet, walletValidation.valid, parsedAmount, fiatCurrency]);

  // Keep card brand synced when active order rail changes
  useEffect(() => {
    if (
      activeOrder &&
      (activeOrder.paymentRail === 'apple_pay' ||
        activeOrder.paymentRail === 'credit_card' ||
        activeOrder.paymentRail === 'prepaid_card' ||
        activeOrder.paymentRail === 'debit_direct')
    ) {
      setCardBrand(CARD_BRANDS_BY_RAIL[activeOrder.paymentRail][0]);
      setTerminalReference(`POS-${activeOrder.referenceCode}`);
      setCardAuthError(null);
    }
  }, [activeOrder?.id, activeOrder?.paymentRail, activeOrder?.referenceCode]);

  // Generate @solana/pay QR code for the active order (or treasury showcase)
  useEffect(() => {
    const targetWallet = activeOrder?.destinationWallet || health?.treasuryPublicKey;
    if (!targetWallet) {
      setQrDataUrl(null);
      setSolanaPayUri(null);
      return;
    }
    try {
      const uri = createSolanaPayUrl({
        recipient: targetWallet,
        amountSol: activeOrder ? activeOrder.solAmount : quote?.solAmount,
        label: 'SolRamp Payment POS',
        message: activeOrder
          ? `Order ${activeOrder.referenceCode} (${activeOrder.fiatAmount.toFixed(2)} ${activeOrder.fiatCurrency})`
          : 'SolRamp POS Solana Pay Endpoint',
        memo: activeOrder?.referenceCode,
      });
      setSolanaPayUri(uri);
      QRCode.toDataURL(uri, {
        width: 196,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then((url) => setQrDataUrl(url))
        .catch(() => setQrDataUrl(null));
    } catch {
      setQrDataUrl(null);
      setSolanaPayUri(null);
    }
  }, [activeOrder, health?.treasuryPublicKey, quote?.solAmount]);

  const handleGooglePayClick = useCallback(async () => {
    if (!activeOrder || !googlePayConfig?.configured) return;
    setGooglePayError(null);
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
            buttonType: 'pay',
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

  const handleKeypadPress = (key: string) => {
    setPosError(null);
    if (key === 'backspace') {
      setAmountStr((prev) => (prev.length <= 1 ? '0' : prev.slice(0, -1)));
      return;
    }
    if (key === '.') {
      setAmountStr((prev) => (prev.includes('.') ? prev : `${prev}.`));
      return;
    }
    setAmountStr((prev) => {
      if (prev === '0') return key;
      const [, dec] = prev.split('.');
      if (dec && dec.length >= 2) return prev;
      if (prev.length >= 7) return prev;
      return `${prev}${key}`;
    });
  };

  const handleStartPosSale = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosError(null);
    setCardAuthError(null);
    setGooglePayError(null);
    setSettleError(null);

    if (!walletValidation.valid) {
      setPosError('Enter a valid customer Solana wallet address before starting POS checkout.');
      return;
    }

    const railInfo = PAYMENT_RAILS.find((r) => r.id === selectedTender);
    if (
      !railInfo ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount < railInfo.minAmount ||
      parsedAmount > railInfo.maxAmount
    ) {
      setPosError(
        `Amount for ${railInfo?.shortLabel || selectedTender} must be between ${railInfo?.minAmount ?? 5} and ${railInfo?.maxAmount ?? 5000} ${fiatCurrency}.`
      );
      return;
    }

    setCreatingOrder(true);
    try {
      const order = await solramp.createOrder({
        destinationWallet: recipientWallet.trim(),
        fiatAmount: parsedAmount,
        fiatCurrency,
        paymentRail: selectedTender as PaymentRailId,
      });
      onOrderCreated(order);
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Unable to start POS sale.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleAuthorizePosCard = async (e: React.FormEvent) => {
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
    setAuthorizingCard(true);
    try {
      const res = await solramp.authorizePosCard({
        orderId: activeOrder.id,
        rail: activeOrder.paymentRail,
        cardBrand,
        last4: cardLast4.trim(),
        terminalReference: terminalReference.trim(),
        autoSettle: Boolean(operatorToken),
        operatorToken,
      });
      onOrderUpdated(res.order);
      if (res.settled) await onRefreshHealth();
    } catch (err) {
      setCardAuthError(
        err instanceof Error ? err.message : 'POS authorization failed.'
      );
    } finally {
      setAuthorizingCard(false);
    }
  };

  const handleLaunchApplePayW3C = async () => {
    if (!activeOrder) return;
    setCardAuthError(null);
    setW3cRunning(true);
    try {
      const res = await launchW3CPaymentRequest({
        label: `SolRamp POS (${activeOrder.solAmount.toFixed(6)} SOL)`,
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
        err instanceof Error ? err.message : 'Apple Pay / W3C PaymentRequest unavailable.'
      );
    } finally {
      setW3cRunning(false);
    }
  };

  const handleSettlePosOrder = async () => {
    if (!activeOrder || !operatorToken) return;
    setSettling(true);
    setSettleError(null);
    try {
      const settled = await solramp.settleOrder(activeOrder.id, operatorToken);
      onOrderUpdated(settled);
      await onRefreshHealth();
    } catch (err) {
      setSettleError(
        err instanceof Error ? err.message : 'On-chain POS settlement failed.'
      );
    } finally {
      setSettling(false);
    }
  };

  const activeIsPosCardRail =
    activeOrder?.paymentRail === 'apple_pay' ||
    activeOrder?.paymentRail === 'credit_card' ||
    activeOrder?.paymentRail === 'prepaid_card' ||
    activeOrder?.paymentRail === 'debit_direct';

  return (
    <div className="space-y-6">
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Column: POS Register & 4 Tender Selector */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Onramp Payment POS
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Point-of-sale checkout accepting Google Pay, Credit Card, Prepaid Card &amp; Apple Pay
            </p>
          </div>

          <div
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            role="group"
            aria-label="POS currency"
          >
            {(['USD', 'EUR', 'GBP'] as FiatCurrency[]).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setFiatCurrency(curr)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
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

        <form onSubmit={handleStartPosSale} className="p-6 space-y-6">
          {/* Amount Display + Numeric Keypad */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
            <div className="md:col-span-6 space-y-3">
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>POS Sale Total ({fiatCurrency})</span>
                  <span className="font-mono text-teal-700 font-medium">0.00% Fee</span>
                </div>
                <div className="text-3xl font-semibold font-mono tabular-nums text-slate-900 tracking-tight">
                  {amountStr} <span className="text-base text-slate-500">{fiatCurrency}</span>
                </div>
                <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs">
                  <span className="text-slate-600">SOL Output</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {quoteLoading
                      ? 'Quoting...'
                      : quote
                        ? `${quote.solAmount.toFixed(6)} SOL`
                        : '0.000000 SOL'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {QUICK_POS_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountStr(amt)}
                    className={`px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md border transition-colors ${
                      amountStr === amt
                        ? 'border-teal-600 bg-teal-50 text-teal-800 font-medium'
                        : 'border-slate-200 text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    {amt} {fiatCurrency}
                  </button>
                ))}
              </div>
            </div>

            <div className="md:col-span-6 grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'backspace'].map(
                (key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleKeypadPress(key)}
                    className="h-11 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 active:bg-slate-100 text-sm font-mono font-medium text-slate-900 flex items-center justify-center transition-colors"
                    aria-label={key === 'backspace' ? 'Backspace' : `Digit ${key}`}
                  >
                    {key === 'backspace' ? <Delete className="w-4 h-4 text-slate-600" /> : key}
                  </button>
                )
              )}
            </div>
          </div>

          <hr className="border-slate-200" />

          {/* 5 Accepted POS Payment Tenders */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-medium text-slate-800">
                Accepted POS Payment Method (5)
              </span>
              <span className="text-xs text-slate-500">
                Google Pay · Credit Card · Prepaid Card · Direct Debit · Apple Pay
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {POS_TENDER_META.map((tender) => {
                const selected = selectedTender === tender.id;
                return (
                  <button
                    key={tender.id}
                    type="button"
                    onClick={() => setSelectedTender(tender.id)}
                    className={`text-left p-3.5 rounded-lg border transition-colors space-y-1.5 ${
                      selected
                        ? 'border-teal-600 bg-teal-50/40'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-slate-900">
                        <span className={selected ? 'text-teal-700' : 'text-slate-500'}>
                          {tender.icon}
                        </span>
                        {tender.label}
                      </span>
                      <span className="text-xs font-mono text-teal-700 font-medium">
                        Accepted
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{tender.subtitle}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <hr className="border-slate-200" />

          {/* Customer Solana Destination Wallet */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label
                htmlFor="pos-wallet-input"
                className="text-sm font-medium text-slate-800"
              >
                Customer Solana Recipient Wallet
              </label>
              <span className="text-xs text-slate-500">
                Cluster: {health?.cluster === 'mainnet-beta' ? 'Mainnet-Beta' : 'Devnet'}
              </span>
            </div>
            <div className="relative">
              <Wallet className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="pos-wallet-input"
                type="text"
                value={recipientWallet}
                onChange={(e) => setRecipientWallet(e.target.value)}
                placeholder="Paste customer Solana Base58 wallet address..."
                className="w-full h-11 pl-10 pr-4 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            {recipientWallet.trim().length > 0 && !walletValidation.valid && (
              <p className="mt-2 text-xs text-red-600 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Enter a valid Solana Base58 public key.
              </p>
            )}
          </div>

          {posError && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{posError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={creatingOrder || !walletValidation.valid || !quote}
            className="w-full h-11 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            {creatingOrder ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Opening POS Checkout...
              </>
            ) : (
              <>
                Start POS Sale ({amountStr} {fiatCurrency})
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      </div>

      {/* Right Column: Active POS Payment Processor & @solana/pay QR */}
      <div className="xl:col-span-5 space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl">
          <div className="px-6 py-5 border-b border-slate-200">
            <h2 className="text-lg font-semibold text-slate-900">
              POS Tender &amp; Settlement
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Authorize card/wallet tender and deliver SOL from Treasury
            </p>
          </div>

          {!activeOrder ? (
            <div className="p-6 text-center space-y-3">
              <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-900">
                Register Ready for Next Customer
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                Enter sale amount, choose Google Pay, Credit Card, Prepaid Card, or Apple Pay,
                and paste the recipient Solana address to launch POS authorization.
              </p>
            </div>
          ) : (
            <div className="p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <p className="text-xs font-mono text-slate-500">
                    {activeOrder.referenceCode} · {activeOrder.paymentInstructions.railName}
                  </p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                    {activeOrder.solAmount.toFixed(6)} SOL
                    <span className="text-xs font-normal text-slate-500 ml-2">
                      ({activeOrder.fiatAmount.toFixed(2)} {activeOrder.fiatCurrency})
                    </span>
                  </p>
                </div>
                <OrderStatusText status={activeOrder.status} />
              </div>

              {/* Google Pay POS Checkout (Production or No-Application Consumer Rail) */}
              {activeOrder.paymentRail === 'google_pay' &&
                activeOrder.status === 'awaiting_payment' && (
                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                    {googlePayConfig?.configured ? (
                      <>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-900">
                            Google Pay POS Processor
                          </span>
                          <span className="font-mono text-slate-600">
                            PRODUCTION
                          </span>
                        </div>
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
                              'Authorize Google Pay'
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
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-900">
                            Google Pay Merchant ID Setup
                          </span>
                          <span className="font-mono text-teal-700 font-medium">
                            Use Card, Apple Pay or QR
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          Add <code className="font-mono">GOOGLE_PAY_ENVIRONMENT=PRODUCTION</code>,{' '}
                          <code className="font-mono">GOOGLE_PAY_MERCHANT_ID</code>, and an ECv2 keypair in Webhooks &amp; Secrets to charge Google Pay directly — or scan the <code className="font-mono">@solana/pay</code> QR below or switch to Credit Card / Apple Pay.
                        </p>
                        <button
                          type="button"
                          onClick={() => setSelectedTender('credit_card')}
                          className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
                        >
                          Switch POS Tender to Credit Card
                        </button>
                      </>
                    )}
                  </div>
                )}

              {/* Credit Card, Prepaid Card, or Apple Pay POS Form */}
              {activeIsPosCardRail && activeOrder.status === 'awaiting_payment' && (
                <form
                  onSubmit={handleAuthorizePosCard}
                  className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">
                      {activeOrder.paymentRail === 'apple_pay'
                        ? 'Apple Pay POS Authorization'
                        : activeOrder.paymentRail === 'prepaid_card'
                          ? 'Prepaid Card POS Authorization'
                          : activeOrder.paymentRail === 'debit_direct'
                            ? 'Direct Debit POS Authorization'
                            : 'Credit Card POS Authorization'}
                    </span>
                    {activeOrder.paymentRail === 'apple_pay' && (
                      <span className="font-mono text-slate-600">
                        {applePaySupported
                          ? 'ApplePaySession Ready'
                          : w3cSupported
                            ? 'W3C PaymentRequest Ready'
                            : 'POS Trace'}
                      </span>
                    )}
                  </div>

                  {activeOrder.paymentRail === 'apple_pay' && (
                    <button
                      type="button"
                      onClick={handleLaunchApplePayW3C}
                      disabled={w3cRunning}
                      className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-2"
                    >
                      {w3cRunning ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Opening Apple Pay / W3C Sheet...
                        </>
                      ) : (
                        'Launch Apple Pay / W3C Payment Sheet'
                      )}
                    </button>
                  )}

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Record tokenized POS terminal confirmation (never collects raw card numbers or CVV).
                  </p>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Network / Brand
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
                        onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="4242"
                        className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      POS Approval / 3DS Trace Code
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={terminalReference}
                      onChange={(e) => setTerminalReference(e.target.value)}
                      placeholder={`POS-${activeOrder.referenceCode}`}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                    />
                  </div>

                  {cardAuthError && (
                    <p className="text-xs text-red-600 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      {cardAuthError}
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
                        Recording POS Authorization...
                      </>
                    ) : (
                      'Authorize POS Card Payment'
                    )}
                  </button>
                </form>
              )}

              {/* Ready to Settle On-Chain */}
              {(activeOrder.status === 'payment_submitted' ||
                activeOrder.status === 'failed') && (
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 space-y-3">
                  <div className="flex items-start gap-2">
                    <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1 text-xs">
                      <p className="font-semibold text-slate-900">
                        POS Payment Authorized — Ready for On-Chain SOL Transfer
                      </p>
                      <p className="text-slate-600 font-mono break-all">
                        {activeOrder.buyerPaymentReceipt}
                      </p>
                    </div>
                  </div>
                  {settleError && (
                    <p className="text-xs text-red-600">{settleError}</p>
                  )}
                  {operatorToken ? (
                    <button
                      type="button"
                      onClick={handleSettlePosOrder}
                      disabled={settling || !health?.treasuryConfigured}
                      className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium flex items-center justify-center gap-2"
                    >
                      {settling ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Sending SOL On-Chain...
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5" />
                          Settle POS Sale On-Chain Now
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onNavigateToTreasury}
                      className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center justify-center gap-2"
                    >
                      Open Treasury to Sign &amp; Send SOL
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              {/* Settled Confirmation */}
              {activeOrder.status === 'settled' && activeOrder.txSignature && (
                <div className="p-4 rounded-lg border border-teal-200 bg-teal-50/50 space-y-2.5 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-teal-900">
                    <CheckCircle2 className="w-4 h-4 text-teal-700" />
                    POS Sale Settled On-Chain
                  </div>
                  <div className="font-mono text-slate-800 break-all">
                    Sig: {activeOrder.txSignature}
                  </div>
                  {activeOrder.explorerUrl && (
                    <a
                      href={activeOrder.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium flex items-center justify-center gap-2"
                    >
                      Verify on Solana Explorer
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* @solana/pay QR Terminal */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <QrCode className="w-4 h-4 text-teal-700" />
              <span className="text-sm font-semibold text-slate-900">
                @solana/pay Terminal QR
              </span>
            </div>
            {solanaPayUri && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(solanaPayUri);
                  setCopiedUri(true);
                  setTimeout(() => setCopiedUri(false), 1500);
                }}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                {copiedUri ? 'Copied URI' : 'Copy URI'}
              </button>
            )}
          </div>

          {qrDataUrl ? (
            <div className="flex items-center gap-4">
              <img
                src={qrDataUrl}
                alt="Solana Pay QR Code"
                className="w-28 h-28 rounded-lg border border-slate-200 bg-white shrink-0"
              />
              <div className="space-y-1 text-xs text-slate-600 min-w-0">
                <p className="font-medium text-slate-900">
                  {activeOrder ? `Order ${activeOrder.referenceCode}` : 'Treasury Address QR'}
                </p>
                <p className="leading-relaxed">
                  Encoded with <span className="font-mono">@solana/pay</span>{' '}
                  <span className="font-mono">encodeURL()</span> for Solana wallet scanning and delivery verification.
                </p>
                <p className="font-mono text-[11px] text-slate-500 truncate">
                  {solanaPayUri}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Initialize the Treasury wallet or start a POS sale to render a live @solana/pay QR URI.
            </p>
          )}
        </div>
      </div>
    </div>

    {/* Self-Owned Mainnet Package & Protocol Modules Lookup */}
    <div className="bg-white border border-slate-200 rounded-xl">
      <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Self-Owned Mainnet Onramp Package Modules
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Live from <span className="font-mono">GET /api/v1/onramp-providers/no-application</span> · Zero third-party onramp packages
          </p>
        </div>
        <span className="text-xs font-mono text-teal-700 font-medium">
          100% Self-Hosted (@solramp/sdk)
        </span>
      </div>

      {providerRealityNote && (
        <div className="mx-6 mt-5 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
          <strong className="text-slate-900">Self-Owned Mainnet Architecture:</strong>{' '}
          {providerRealityNote}
        </div>
      )}

      <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
        {noAppProviders.map((provider) => (
          <div
            key={provider.id}
            className="p-4 rounded-lg border border-slate-200 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900">
                  {provider.name}
                </h4>
              </div>
              <p className="text-xs font-mono text-teal-700">
                {provider.packageOrProtocol}
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                {provider.notes}
              </p>
              <div className="pt-1 space-y-1 text-[11px] text-slate-500">
                <div>
                  <span className="text-slate-700 font-medium">Methods:</span>{' '}
                  {provider.supportedMethods.join(', ')}
                </div>
                <div>
                  <span className="text-slate-700 font-medium">Solana:</span>{' '}
                  {provider.solanaSupport}
                </div>
              </div>
            </div>

            {provider.npmPackage && (
              <p className="text-[11px] font-mono text-slate-600">
                package: {provider.npmPackage} · Self-Owned / Permissionless
              </p>
            )}

            <div className="flex items-center gap-2">
              {provider.githubUrl && (
                <a
                  href={provider.githubUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center justify-center gap-1"
                >
                  Solana Foundation Repo
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {provider.checkoutUrl ? (
                <a
                  href={provider.checkoutUrl}
                  className="flex-1 h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  Launch @solana/pay URI
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span className="text-[11px] font-mono text-slate-500">
                  {provider.id === 'solramp_p2p'
                    ? 'Active in Free P2P Onramp tab'
                    : provider.id === 'solana_pay'
                      ? 'Paste recipient wallet above to build live URI'
                      : 'Active in local @solramp/sdk'}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
    </div>
  );
};
