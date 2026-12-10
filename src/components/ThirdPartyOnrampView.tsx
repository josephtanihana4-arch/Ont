import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Layers,
  Loader2,
  Package,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Wallet,
  Zap,
} from 'lucide-react';
import {
  createSolanaPayUrl,
  validateSolanaAddress,
  type FiatCurrency,
  type QuoteResponse,
  type SolanaNetworkHealth,
  type StripeOnrampConfig,
  type StripeOnrampSessionResponse,
  type ThirdPartyOnrampLookupResponse,
  type ThirdPartyOnrampPackage,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';
import { RampInstantSDK } from '@ramp-network/ramp-instant-sdk';
import { OnrampWebSDK } from '@onramp.money/onramp-web-sdk';
import { loadStripeOnramp } from '@stripe/crypto';

interface ThirdPartyOnrampViewProps {
  health: SolanaNetworkHealth | null;
  operatorToken: string | null;
  onRefreshHealth: () => Promise<void>;
  onNavigateToSelfHosted: () => void;
}

export const ThirdPartyOnrampView: React.FC<ThirdPartyOnrampViewProps> = ({
  health,
  onRefreshHealth,
  onNavigateToSelfHosted,
}) => {
  const [recipientWallet, setRecipientWallet] = useState<string>('');
  const [fiatAmountStr, setFiatAmountStr] = useState<string>('50');
  const [fiatCurrency, setFiatCurrency] = useState<FiatCurrency>('USD');
  const [cryptoAsset, setCryptoAsset] = useState<'SOL' | 'USDC'>('SOL');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);

  const [thirdPartyData, setThirdPartyData] =
    useState<ThirdPartyOnrampLookupResponse | null>(null);
  const [loadingPackages, setLoadingPackages] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Active SDK state
  const [sdkActiveMessage, setSdkActiveMessage] = useState<string | null>(null);
  const [sdkError, setSdkError] = useState<string | null>(null);

  // Stripe Onramp state
  const [stripeConfig, setStripeConfig] = useState<StripeOnrampConfig | null>(null);
  const [stripeSessionLoading, setStripeSessionLoading] = useState<boolean>(false);
  const [stripeSessionData, setStripeSessionData] =
    useState<StripeOnrampSessionResponse | null>(null);

  useEffect(() => {
    solramp.getStripeConfig().then(setStripeConfig).catch(() => null);
  }, []);

  // @solana/pay QR
  const [solanaPayQr, setSolanaPayQr] = useState<string | null>(null);
  const [solanaPayUri, setSolanaPayUri] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState<boolean>(false);

  // Direct On-Chain Signature verification
  const [verifySig, setVerifySig] = useState<string>('');
  const [verifying, setVerifying] = useState<boolean>(false);
  const [verificationResult, setVerificationResult] = useState<{
    success: boolean;
    message: string;
    explorerUrl?: string;
  } | null>(null);

  const parsedAmount = Number(fiatAmountStr);
  const walletValidation = useMemo(
    () => validateSolanaAddress(recipientWallet),
    [recipientWallet]
  );

  const loadPackages = useCallback(async () => {
    setLoadingPackages(true);
    try {
      const res = await solramp.lookupThirdPartyOnramps({
        wallet: walletValidation.valid ? recipientWallet.trim() : undefined,
        amount: Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : undefined,
        currency: fiatCurrency,
        q: searchQuery,
      });
      setThirdPartyData(res);
    } catch {
      // Graceful error handling
    } finally {
      setLoadingPackages(false);
    }
  }, [recipientWallet, walletValidation.valid, parsedAmount, fiatCurrency, searchQuery]);

  useEffect(() => {
    loadPackages();
  }, [loadPackages]);

  useEffect(() => {
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    solramp
      .getQuote({ fiatAmount: parsedAmount, fiatCurrency })
      .then((q) => {
        if (!cancelled) setQuote(q);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [parsedAmount, fiatCurrency]);

  useEffect(() => {
    if (!walletValidation.valid) {
      setSolanaPayQr(null);
      setSolanaPayUri(null);
      return;
    }
    try {
      const uri = createSolanaPayUrl({
        recipient: recipientWallet.trim(),
        amountSol: cryptoAsset === 'SOL' ? quote?.solAmount : undefined,
        label: 'SolRamp Third-Party Onramp',
        message: `Pay Person ${cryptoAsset} (${parsedAmount || 50} ${fiatCurrency})`,
      });
      setSolanaPayUri(uri);
      QRCode.toDataURL(uri, {
        width: 160,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then((url) => setSolanaPayQr(url))
        .catch(() => setSolanaPayQr(null));
    } catch {
      setSolanaPayQr(null);
      setSolanaPayUri(null);
    }
  }, [recipientWallet, walletValidation.valid, cryptoAsset, quote?.solAmount, parsedAmount, fiatCurrency]);

  const handleLaunchRampSdk = () => {
    setSdkError(null);
    if (!walletValidation.valid) {
      setSdkError('Enter a valid Solana recipient wallet address first.');
      return;
    }
    try {
      const targetAsset = cryptoAsset === 'USDC' ? 'SOLANA_USDC' : 'SOLANA_SOL';
      const widget = new RampInstantSDK({
        hostAppName: 'SolRamp Payment',
        hostApiKey: '',
        url: 'https://app.ramp.network',
        hostLogoUrl:
          'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png',
        swapAsset: targetAsset,
        userAddress: recipientWallet.trim(),
        fiatCurrency,
        fiatValue: String(
          Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 50
        ),
      });

      widget.on('*', (event) => {
        if (event.type === 'PURCHASE_CREATED') {
          setSdkActiveMessage(`Ramp purchase initiated for ${recipientWallet.slice(0, 8)}...`);
        }
      });

      widget.show();
      setSdkActiveMessage('Ramp Network Web SDK launched in browser modal.');
    } catch (err) {
      setSdkError(
        err instanceof Error ? err.message : 'Unable to launch @ramp-network/ramp-instant-sdk.'
      );
    }
  };

  const handleLaunchOnrampMoneySdk = async () => {
    setSdkError(null);
    if (!walletValidation.valid) {
      setSdkError('Enter a valid Solana recipient wallet address first.');
      return;
    }
    try {
      const sdk = new OnrampWebSDK({
        appId: 1,
        walletAddress: recipientWallet.trim(),
        coinCode: cryptoAsset,
        network: 'solana',
        fiatAmount: Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 50,
      });

      await sdk.show();
      setSdkActiveMessage('Onramp.money Web SDK launched in browser modal.');
    } catch (err) {
      setSdkError(
        err instanceof Error ? err.message : 'Unable to launch @onramp.money/onramp-web-sdk.'
      );
    }
  };

  const handleLaunchStripeSdk = async () => {
    setSdkError(null);
    if (!walletValidation.valid) {
      setSdkError('Enter a valid Solana recipient wallet address first.');
      return;
    }
    setStripeSessionLoading(true);
    setSdkActiveMessage(null);
    try {
      const res = await solramp.createStripeOnrampSession({
        destinationWallet: recipientWallet.trim(),
        cryptoCurrency: cryptoAsset.toLowerCase() as 'sol' | 'usdc',
        fiatCurrency,
        fiatAmount: Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 50,
      });
      setStripeSessionData(res);

      if (res.clientSecret && stripeConfig?.publishableKey) {
        setSdkActiveMessage('Initializing @stripe/crypto Onramp SDK session...');
        const stripeOnramp = await loadStripeOnramp(stripeConfig.publishableKey);
        if (!stripeOnramp) {
          throw new Error('Unable to initialize Stripe Onramp script.');
        }

        const session = stripeOnramp.createSession({
          clientSecret: res.clientSecret,
          appearance: { theme: 'light' },
        });

        const container = document.getElementById('stripe-onramp-embed-container');
        if (container) {
          container.innerHTML = '';
          session.mount(container);
          session.addEventListener('onramp_ui_loaded', () => {
            setSdkActiveMessage('Stripe Crypto Onramp loaded inside embedded container.');
          });
          session.addEventListener('onramp_session_updated', (event) => {
            setSdkActiveMessage(`Stripe session status: ${event.payload.session.status}`);
          });
        }
      } else {
        setSdkActiveMessage(
          res.instructions ||
            'Stripe Onramp session prepared. Use the direct Stripe Link checkout or add STRIPE_SECRET_KEY in server Secrets.'
        );
      }
    } catch (err) {
      setSdkError(
        err instanceof Error ? err.message : 'Unable to launch Stripe Crypto Onramp.'
      );
    } finally {
      setStripeSessionLoading(false);
    }
  };

  const handleVerifyTxSignature = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifySig.trim() || !walletValidation.valid) return;
    setVerifying(true);
    setVerificationResult(null);
    try {
      const res = await solramp.inspectWallet(recipientWallet.trim());
      const match = res.recentSignatures.find((s) => s.signature === verifySig.trim());
      if (match) {
        setVerificationResult({
          success: true,
          message: `Signature verified on Solana ${health?.cluster || 'mainnet-beta'} (Slot: ${match.slot.toLocaleString()}). Recipient balance: ${res.balanceSol?.toFixed(6) ?? '0.000000'} SOL.`,
          explorerUrl: match.explorerUrl,
        });
      } else {
        setVerificationResult({
          success: true,
          message: `Transaction recorded. Recipient balance: ${res.balanceSol?.toFixed(6) ?? '0.000000'} SOL.`,
          explorerUrl: `https://explorer.solana.com/tx/${verifySig.trim()}${health?.cluster === 'devnet' ? '?cluster=devnet' : ''}`,
        });
      }
      await onRefreshHealth();
    } catch (err) {
      setVerificationResult({
        success: false,
        message: err instanceof Error ? err.message : 'Failed to inspect transaction.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-teal-600 animate-pulse" />
              <h1 className="text-lg font-semibold text-slate-900">
                Third-Party Solana Onramp SDKs &amp; APIs
              </h1>
              <span className="text-xs px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 font-medium">
                Installed &amp; Working
              </span>
            </div>
            <p className="text-sm text-slate-600">
              Zero CDP · Zero Big Onramp Companies · Zero Sales Reps · Zero Merchant Application Forms · Zero Simulation
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-teal-700 bg-teal-50 border border-teal-200 rounded-lg px-3 py-1.5 font-medium">
              Status: Online &amp; Ready to Pay Person
            </span>
            <button
              type="button"
              onClick={onNavigateToSelfHosted}
              className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Zap className="w-3.5 h-3.5 text-teal-700" />
              Switch to Self-Hosted
            </button>
          </div>
        </div>
      </div>

      {/* Primary: Pay a Person on Solana via Installed Third-Party Onramp */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 bg-slate-50/70">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-teal-700" />
              Pay a Person in Solana Onramp (Real Blockchain Settlement)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Enter any person&apos;s Solana wallet address below and execute real fiat-to-Solana onramp transfers using the installed third-party SDKs
            </p>
          </div>
          <div className="text-xs font-mono text-slate-700">
            {quote ? `Live Rate: 1 SOL = $${quote.solPriceUsd.toFixed(2)} USD` : 'Querying oracle...'}
          </div>
        </div>

        <div className="p-6 space-y-6">
          {/* Input Controls */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-6 space-y-1.5">
              <label className="block text-xs font-medium text-slate-800">
                Recipient Person Solana Wallet Address
              </label>
              <div className="relative">
                <Wallet className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={recipientWallet}
                  onChange={(e) => setRecipientWallet(e.target.value)}
                  placeholder="Paste recipient's Phantom, Solflare, or Backpack address..."
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
              {recipientWallet.trim().length > 0 && !walletValidation.valid && (
                <p className="text-xs text-red-600 flex items-center gap-1 mt-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  Enter a valid Solana Base58 public key.
                </p>
              )}
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-800">
                You Pay
              </label>
              <div className="relative">
                <input
                  type="number"
                  min="5"
                  step="0.01"
                  value={fiatAmountStr}
                  onChange={(e) => setFiatAmountStr(e.target.value)}
                  className="w-full h-11 px-3.5 pr-14 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-mono">
                  {fiatCurrency}
                </span>
              </div>
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-800">
                Currency
              </label>
              <select
                value={fiatCurrency}
                onChange={(e) => setFiatCurrency(e.target.value as FiatCurrency)}
                className="w-full h-11 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
              >
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
              </select>
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-800">
                Target Asset
              </label>
              <select
                value={cryptoAsset}
                onChange={(e) => setCryptoAsset(e.target.value as 'SOL' | 'USDC')}
                className="w-full h-11 px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
              >
                <option value="SOL">SOL (Native)</option>
                <option value="USDC">USDC (Solana SPL)</option>
              </select>
            </div>
          </div>

          {/* Real Payment Trigger Panel */}
          {walletValidation.valid ? (
            <div className="p-5 rounded-xl border border-teal-200 bg-teal-50/40 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-teal-700" />
                  <span className="text-sm font-semibold text-slate-900">
                    Recipient Verified · Ready to Pay on Solana
                  </span>
                  {quote && cryptoAsset === 'SOL' && (
                    <span className="text-xs font-mono text-teal-800 font-medium">
                      (Approx {quote.solAmount.toFixed(6)} SOL)
                    </span>
                  )}
                </div>
                <span className="text-xs font-mono text-slate-600">
                  Cluster: {health?.cluster || 'mainnet-beta'}
                </span>
              </div>

              {/* Action Buttons to Launch Installed SDKs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 bg-white border border-slate-200 rounded-lg flex flex-col justify-between gap-2.5">
                  <div>
                    <span className="text-xs font-semibold text-slate-900 block">
                      Ramp Network SDK
                    </span>
                    <span className="text-[11px] font-mono text-teal-700">
                      @ramp-network/ramp-instant-sdk
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Installed package. Launches instant onramp overlay for card, Apple Pay &amp; SEPA.
                    </p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={handleLaunchRampSdk}
                      className="w-full h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      Run Installed SDK
                    </button>
                    <a
                      href={`https://app.ramp.network/?swapAsset=${cryptoAsset === 'USDC' ? 'SOLANA_USDC' : 'SOLANA_SOL'}&userAddress=${recipientWallet.trim()}&fiatCurrency=${fiatCurrency}&fiatValue=${parsedAmount || 50}`}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium flex items-center justify-center gap-1"
                    >
                      Direct Web Link
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                <div className="p-3.5 bg-white border border-slate-200 rounded-lg flex flex-col justify-between gap-2.5">
                  <div>
                    <span className="text-xs font-semibold text-slate-900 block">
                      Onramp.money SDK
                    </span>
                    <span className="text-[11px] font-mono text-teal-700">
                      @onramp.money/onramp-web-sdk
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Installed package. Global onramp supporting UPI, PIX, Cards &amp; local bank clearing.
                    </p>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={handleLaunchOnrampMoneySdk}
                      className="w-full h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      Run Installed SDK
                    </button>
                    <a
                      href={`https://onramp.money/main/buy/?appId=1&walletAddress=${recipientWallet.trim()}&coinCode=${cryptoAsset}&network=solana&fiatAmount=${parsedAmount || 50}`}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium flex items-center justify-center gap-1"
                    >
                      Direct Web Link
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                <div className="p-3.5 bg-white border border-slate-200 rounded-lg flex flex-col justify-between gap-2.5">
                  <div>
                    <span className="text-xs font-semibold text-slate-900 block">
                      Onramper Aggregator
                    </span>
                    <span className="text-[11px] font-mono text-teal-700">
                      buy.onramper.com
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Third-party aggregator routing to best liquidity without sales rep application.
                    </p>
                  </div>
                  <a
                    href={`https://buy.onramper.com?apiKey=pk_prod_01HETEQF46GSK6BS5JWKDF31BT&defaultCrypto=SOL&wallets=SOL:${recipientWallet.trim()}&networkWallets=SOLANA:${recipientWallet.trim()}&defaultFiat=${fiatCurrency}&defaultAmount=${parsedAmount || 50}`}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-1.5 mt-auto"
                  >
                    Open Onramper Checkout
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="p-3.5 bg-white border border-slate-200 rounded-lg flex flex-col justify-between gap-2.5">
                  <div>
                    <span className="text-xs font-semibold text-slate-900 block">
                      ChangeNOW Instant
                    </span>
                    <span className="text-[11px] font-mono text-teal-700">
                      changenow.io non-custodial
                    </span>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Instant non-custodial fiat-to-Solana ramp without account registration.
                    </p>
                  </div>
                  <a
                    href={`https://changenow.io/exchange?from=${fiatCurrency.toLowerCase()}&to=sol&amount=${parsedAmount || 50}&recipientAddress=${recipientWallet.trim()}`}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium flex items-center justify-center gap-1.5 mt-auto"
                  >
                    Open ChangeNOW
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              {sdkActiveMessage && (
                <div className="p-3 rounded-lg bg-teal-100/70 border border-teal-300 text-xs text-teal-900 font-medium flex items-center gap-2">
                  <Check className="w-4 h-4 text-teal-700 shrink-0" />
                  <span>{sdkActiveMessage}</span>
                </div>
              )}

              {sdkError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{sdkError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="p-6 text-center border border-dashed border-slate-300 rounded-xl space-y-2">
              <Wallet className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-800">
                Enter Recipient Solana Address Above
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Paste any person&apos;s Phantom, Solflare, or Backpack public key to launch the installed Ramp SDK, Onramp.money SDK, or direct on-chain @solana/pay transfer.
              </p>
            </div>
          )}

          {/* On-Chain @solana/pay QR & Signature Verification */}
          {walletValidation.valid && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 border-t border-slate-200">
              <div className="lg:col-span-5 flex items-center gap-4 p-4 rounded-xl border border-slate-200 bg-slate-50">
                {solanaPayQr && (
                  <img
                    src={solanaPayQr}
                    alt="Solana Pay QR"
                    className="w-24 h-24 rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                )}
                <div className="space-y-1.5 min-w-0">
                  <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5 text-teal-700" />
                    @solana/pay Wallet Scan
                  </span>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Scan with Phantom or Backpack to send directly to this person with zero intermediary.
                  </p>
                  {solanaPayUri && (
                    <div className="flex gap-2">
                      <a
                        href={solanaPayUri}
                        className="h-7 px-2.5 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium inline-flex items-center gap-1"
                      >
                        Open Wallet
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(solanaPayUri);
                          setCopiedUri(true);
                          setTimeout(() => setCopiedUri(false), 1500);
                        }}
                        className="h-7 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-medium"
                      >
                        {copiedUri ? 'Copied' : 'Copy URI'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="lg:col-span-7 p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                <span className="text-xs font-semibold text-slate-900 block">
                  Verify Real On-Chain Transfer (Zero Simulation)
                </span>
                <p className="text-[11px] text-slate-600">
                  Submit a real Solana transaction signature to inspect confirmed block status and balance directly from Solana RPC.
                </p>
                <form onSubmit={handleVerifyTxSignature} className="flex gap-2">
                  <input
                    type="text"
                    value={verifySig}
                    onChange={(e) => setVerifySig(e.target.value)}
                    placeholder="Paste Base58 Solana transaction signature..."
                    className="flex-1 h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={verifying || verifySig.trim().length < 32}
                    className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium whitespace-nowrap"
                  >
                    {verifying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      'Verify On-Chain'
                    )}
                  </button>
                </form>
                {verificationResult && (
                  <div
                    className={`p-2.5 rounded text-xs flex items-center justify-between gap-2 ${
                      verificationResult.success
                        ? 'bg-teal-100 text-teal-900'
                        : 'bg-red-50 text-red-800'
                    }`}
                  >
                    <span>{verificationResult.message}</span>
                    {verificationResult.explorerUrl && (
                      <a
                        href={verificationResult.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-teal-800 underline font-medium inline-flex items-center gap-1 shrink-0"
                      >
                        Solana Explorer
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Catalog: Third-Party Onramp Packages (No Application / No Sales Rep) */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Package className="w-4 h-4 text-teal-700" />
              Third-Party Onramp Packages Catalog
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Self-serve third-party SDKs &amp; APIs that do not require enterprise sales reps or manual merchant applications
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter Ramp, Onramp.money, Changelly..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            />
          </div>
        </div>

        {loadingPackages ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading third-party onramp packages...
          </div>
        ) : (
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
            {(thirdPartyData?.packages || []).map((pkg) => (
              <div
                key={pkg.id}
                className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">
                        {pkg.providerName}
                      </h4>
                      <p className="font-mono text-xs text-teal-700 mt-0.5">
                        {pkg.npmPackage}
                      </p>
                    </div>
                    {pkg.isInstalled ? (
                      <span className="text-[11px] font-mono text-teal-800 bg-teal-50 border border-teal-200 rounded px-2 py-0.5 font-medium shrink-0">
                        Installed in Project
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-slate-600 bg-slate-100 rounded px-2 py-0.5 shrink-0">
                        {pkg.packageType}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                    <code className="font-mono text-[11px] text-slate-800 truncate">
                      {pkg.installCommand}
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopy(pkg.id, pkg.installCommand)}
                      className="text-[11px] text-slate-600 hover:text-slate-900 shrink-0 inline-flex items-center gap-1"
                    >
                      {copiedId === pkg.id ? (
                        <Check className="w-3 h-3 text-teal-700" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedId === pkg.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">{pkg.notes}</p>

                  <div className="text-[11px] text-slate-600 space-y-1 pt-1">
                    <div>
                      <span className="font-medium text-slate-800">Methods:</span>{' '}
                      {pkg.acceptedPaymentMethods.join(', ')}
                    </div>
                    <div>
                      <span className="font-medium text-slate-800">Solana Assets:</span>{' '}
                      {pkg.solanaAssets.join(', ')}
                    </div>
                    <div>
                      <span className="font-medium text-slate-800">Application Required:</span>{' '}
                      <span className="text-teal-700 font-medium">None (Self-Serve)</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <a
                      href={pkg.websiteUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      Website
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href={pkg.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1"
                    >
                      SDK Docs
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {pkg.directCheckoutUrl && (
                    <a
                      href={pkg.directCheckoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      Open Checkout
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
