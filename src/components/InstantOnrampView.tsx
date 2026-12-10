import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  Play,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  RampInstantEventTypes,
  RampInstantSDK,
  type RampInstantEvents,
  type RampInstantPurchase,
} from '@ramp-network/ramp-instant-sdk';
import {
  validateSolanaAddress,
  type FiatCurrency,
  type WalletInspectResult,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';

interface RampConfig {
  widgetUrl: string;
  hasHostApiKey: boolean;
  hostApiKey: string | null;
}

type RampPaymentChoice = 'AUTO' | 'CARD' | 'GOOGLEPAY' | 'APPLEPAY' | 'SEPA' | 'PISP';

export const InstantOnrampView: React.FC = () => {
  const [rampConfig, setRampConfig] = useState<RampConfig>({
    widgetUrl: 'https://app.rampnetwork.com/',
    hasHostApiKey: false,
    hostApiKey: null,
  });
  const [walletAddress, setWalletAddress] = useState<string>('');
  const [fiatCurrency, setFiatCurrency] = useState<FiatCurrency>('USD');
  const [fiatAmount, setFiatAmount] = useState<string>('100');
  const [paymentChoice, setPaymentChoice] = useState<RampPaymentChoice>('AUTO');

  const [walletInspect, setWalletInspect] = useState<WalletInspectResult | null>(null);
  const [walletInspecting, setWalletInspecting] = useState<boolean>(false);

  const [widgetOpen, setWidgetOpen] = useState<boolean>(false);
  const [widgetStatus, setWidgetStatus] = useState<string | null>(null);
  const [widgetError, setWidgetError] = useState<string | null>(null);
  const [createdPurchase, setCreatedPurchase] =
    useState<RampInstantPurchase | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const sdkInstanceRef = useRef<RampInstantSDK | null>(null);

  useEffect(() => {
    fetch('/api/v1/ramp-network/config')
      .then((r) => r.json())
      .then((cfg: RampConfig) => setRampConfig(cfg))
      .catch(() => null);

    return () => {
      try {
        sdkInstanceRef.current?.close();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  const validation = useMemo(
    () => validateSolanaAddress(walletAddress),
    [walletAddress]
  );

  useEffect(() => {
    const trimmed = walletAddress.trim();
    if (!trimmed || !validation.valid) {
      setWalletInspect(null);
      return;
    }
    let cancelled = false;
    setWalletInspecting(true);
    solramp
      .inspectWallet(trimmed)
      .then((res) => {
        if (!cancelled) setWalletInspect(res);
      })
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setWalletInspecting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [walletAddress, validation.valid]);

  const directConsumerUrl = useMemo(() => {
    const url = new URL(rampConfig.widgetUrl || 'https://app.rampnetwork.com/');
    url.searchParams.set('defaultAsset', 'SOLANA_SOL');
    url.searchParams.set('swapAsset', 'SOLANA_SOL');
    url.searchParams.set('fiatCurrency', fiatCurrency);
    const num = Number(fiatAmount);
    if (Number.isFinite(num) && num > 0) {
      url.searchParams.set('fiatValue', num.toFixed(2));
    }
    if (validation.valid) {
      url.searchParams.set('userAddress', walletAddress.trim());
    }
    if (rampConfig.hostApiKey) {
      url.searchParams.set('hostApiKey', rampConfig.hostApiKey);
    }
    if (paymentChoice !== 'AUTO') {
      url.searchParams.set('paymentMethodType', paymentChoice);
    }
    return url.toString();
  }, [rampConfig, fiatCurrency, fiatAmount, validation.valid, walletAddress, paymentChoice]);

  const launchEmbeddedWidget = () => {
    setWidgetError(null);
    setWidgetStatus('Initializing @ramp-network/ramp-instant-sdk...');

    if (!validation.valid) {
      setWidgetError('Enter a valid Solana Base58 wallet address first.');
      setWidgetStatus(null);
      return;
    }

    if (sdkInstanceRef.current) {
      try {
        sdkInstanceRef.current.close();
      } catch {
        // Ignore
      }
    }
    if (containerRef.current) {
      containerRef.current.innerHTML = '';
    }

    setWidgetOpen(true);

    // Allow container to render before mounting embedded iframe
    setTimeout(() => {
      if (!containerRef.current) return;
      try {
        const widgetBase = new URL(rampConfig.widgetUrl || 'https://app.rampnetwork.com/');
        if (paymentChoice !== 'AUTO') {
          widgetBase.searchParams.set('paymentMethodType', paymentChoice);
        }

        const ramp = new RampInstantSDK({
          hostAppName: 'SolRamp',
          swapAsset: 'SOLANA_SOL',
          defaultAsset: 'SOLANA_SOL',
          defaultFlow: 'ONRAMP',
          enabledFlows: ['ONRAMP'],
          userAddress: walletAddress.trim(),
          fiatCurrency,
          fiatValue: String(Number(fiatAmount) || 100),
          variant: 'embedded-desktop',
          containerNode: containerRef.current,
          url: widgetBase.toString(),
          ...(rampConfig.hostApiKey ? { hostApiKey: rampConfig.hostApiKey } : {}),
        });

        ramp.on('*', (event: RampInstantEvents) => {
          if (event.type === RampInstantEventTypes.WIDGET_CONFIG_DONE) {
            setWidgetStatus('Ramp Network widget ready.');
          } else if (event.type === RampInstantEventTypes.WIDGET_CONFIG_FAILED) {
            setWidgetError(
              'Embedded widget requires a partner hostApiKey on this domain. Use the Direct Consumer Checkout button on the right to buy without merchant registration.'
            );
            setWidgetStatus(null);
          } else if (event.type === RampInstantEventTypes.PURCHASE_CREATED) {
            setCreatedPurchase(event.payload.purchase);
            setWidgetStatus(
              `Purchase ${event.payload.purchase.id} created (${event.payload.purchase.status}).`
            );
          } else if (event.type === RampInstantEventTypes.WIDGET_CLOSE) {
            setWidgetOpen(false);
          }
        });

        sdkInstanceRef.current = ramp;
        ramp.show();
      } catch (err) {
        setWidgetError(
          err instanceof Error
            ? err.message
            : 'Unable to initialize Ramp Network SDK.'
        );
        setWidgetStatus(null);
      }
    }, 50);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Column: Ramp Instant SDK Configuration & Launcher */}
      <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200">
          <h2 className="text-lg font-semibold text-slate-900">
            Instant Crypto Purchase (Ramp Network)
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Powered by `@ramp-network/ramp-instant-sdk` · Zero Coinbase or Stripe SDKs
          </p>
        </div>

        <div className="p-6 space-y-5">
          {/* Transparency Notice */}
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-xs text-slate-700">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0" />
              External Regulated Onramp (No Merchant Application via Direct Checkout)
            </div>
            <p className="leading-relaxed">
              Ramp Network acts as the regulated merchant of record—so you do not need to
              complete a business merchant application to open their consumer checkout.
              Ramp Network applies its standard card/network fees and buyer identity checks.
            </p>
          </div>

          {/* Wallet Address */}
          <div>
            <label
              htmlFor="ramp-wallet-input"
              className="block text-sm font-medium text-slate-800 mb-2"
            >
              Destination Solana Wallet
            </label>
            <div className="relative">
              <Wallet className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="ramp-wallet-input"
                type="text"
                value={walletAddress}
                onChange={(e) => setWalletAddress(e.target.value)}
                placeholder="Enter Solana Base58 wallet address..."
                className="w-full h-11 pl-10 pr-4 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            {walletInspecting && (
              <p className="mt-2 text-xs text-slate-500 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Checking wallet on Solana...
              </p>
            )}

            {walletInspect?.valid && (
              <p className="mt-2 text-xs text-teal-700 flex items-center gap-1.5 font-mono tabular-nums">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Valid Solana address · Current balance{' '}
                {walletInspect.balanceSol?.toFixed(6) ?? '0.000000'} SOL
              </p>
            )}
          </div>

          {/* Fiat Amount & Currency */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Amount
              </label>
              <input
                type="number"
                min={5}
                step="1"
                value={fiatAmount}
                onChange={(e) => setFiatAmount(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono tabular-nums text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Currency
              </label>
              <select
                value={fiatCurrency}
                onChange={(e) => setFiatCurrency(e.target.value as FiatCurrency)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm bg-white"
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
          </div>

          {/* Preferred Payment Rail */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Payment Method Preference
            </label>
            <select
              value={paymentChoice}
              onChange={(e) =>
                setPaymentChoice(e.target.value as RampPaymentChoice)
              }
              className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm bg-white"
            >
              <option value="AUTO">All Supported Methods (Card, Bank, Mobile)</option>
              <option value="CARD">Debit / Credit Card</option>
              <option value="GOOGLEPAY">Google Pay</option>
              <option value="APPLEPAY">Apple Pay</option>
              <option value="SEPA">SEPA Bank Transfer</option>
              <option value="PISP">Instant Open Banking</option>
            </select>
          </div>

          {/* Action Buttons */}
          <div className="space-y-2.5 pt-1">
            <a
              href={directConsumerUrl}
              target="_blank"
              rel="noreferrer"
              className={`w-full h-11 px-4 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                validation.valid
                  ? 'bg-teal-700 hover:bg-teal-800 text-white'
                  : 'bg-slate-200 text-slate-500 pointer-events-none'
              }`}
            >
              Open Direct Consumer Checkout (No App Needed)
              <ExternalLink className="w-4 h-4" />
            </a>

            <button
              type="button"
              onClick={launchEmbeddedWidget}
              disabled={!validation.valid}
              className="w-full h-10 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Launch Embedded @ramp-network/ramp-instant-sdk
            </button>
          </div>

          {widgetError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{widgetError}</span>
            </div>
          )}

          {widgetStatus && !widgetError && (
            <p className="text-xs text-slate-600">{widgetStatus}</p>
          )}

          {createdPurchase && (
            <div className="p-3.5 rounded-lg bg-teal-50 border border-teal-200 text-xs space-y-1">
              <p className="font-semibold text-teal-900">
                Ramp Purchase Detected ({createdPurchase.status})
              </p>
              <p className="font-mono text-teal-800">
                ID: {createdPurchase.id} · {createdPurchase.cryptoAmount}{' '}
                {createdPurchase.asset.symbol}
              </p>
              {createdPurchase.finalTxHash && (
                <p className="font-mono text-teal-800 break-all">
                  Tx: {createdPurchase.finalTxHash}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Embedded SDK Container */}
      <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-teal-700" />
            <span className="text-sm font-semibold text-slate-900">
              Ramp Network Embedded Widget Viewport
            </span>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {rampConfig.hasHostApiKey
              ? 'RAMP_HOST_API_KEY configured'
              : 'No hostApiKey (consumer URL mode)'}
          </span>
        </div>

        <div className="p-6">
          {!widgetOpen ? (
            <div className="h-[540px] rounded-lg border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-900">
                Ready for Solana Onramp Checkout
              </p>
              <p className="text-xs text-slate-600 max-w-md leading-relaxed">
                Enter your Solana address on the left and click{' '}
                <strong>Open Direct Consumer Checkout</strong> to buy real SOL via Ramp
                Network without any merchant application, or test the embedded{' '}
                <code className="font-mono">@ramp-network/ramp-instant-sdk</code> frame
                here.
              </p>
            </div>
          ) : (
            <div
              ref={containerRef}
              className="w-full h-[640px] rounded-lg overflow-hidden border border-slate-200 bg-white"
            />
          )}
        </div>
      </div>
    </div>
  );
};
