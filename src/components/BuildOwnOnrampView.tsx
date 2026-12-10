import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Building2,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  GitBranch,
  Landmark,
  Loader2,
  Package,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Star,
  UserCheck,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  createSolanaPayUrl,
  validateSolanaAddress,
  type CompanyOnrampLookupResponse,
  type FiatCurrency,
  type GitHubPaymentServicePackage,
  type GooglePayProcessorConfig,
  type NoApplicationOnrampProvider,
  type OwnOnrampBlueprintStep,
  type PaymentRailId,
  type QuoteResponse,
  type SolanaNetworkHealth,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';

type LookupRailFilter = PaymentRailId | 'solana_pay' | 'all';

const RAIL_FILTER_OPTIONS: Array<{ id: LookupRailFilter; label: string }> = [
  { id: 'all', label: 'All Accepted Rails' },
  { id: 'google_pay', label: 'Google Pay' },
  { id: 'apple_pay', label: 'Apple Pay' },
  { id: 'credit_card', label: 'Credit Card' },
  { id: 'prepaid_card', label: 'Prepaid Card' },
  { id: 'debit_direct', label: 'Direct Debit' },
  { id: 'bank_ach', label: 'FedNow / ACH' },
  { id: 'sepa_instant', label: 'SEPA Instant' },
  { id: 'wire_transfer', label: 'Wire / SWIFT' },
  { id: 'p2p_instant', label: 'P2P Instant' },
  { id: 'solana_pay', label: '@solana/pay' },
];

interface BuildOwnOnrampViewProps {
  health: SolanaNetworkHealth | null;
  onNavigate: (tab: 'buy' | 'pos' | 'p2p' | 'treasury' | 'webhooks' | 'sdk') => void;
}

export const BuildOwnOnrampView: React.FC<BuildOwnOnrampViewProps> = ({
  health,
  onNavigate,
}) => {
  const [providers, setProviders] = useState<NoApplicationOnrampProvider[]>([]);
  const [blueprintSteps, setBlueprintSteps] = useState<OwnOnrampBlueprintStep[]>([]);
  const [summaryNote, setSummaryNote] = useState<string | null>(null);
  const [googlePayConfig, setGooglePayConfig] =
    useState<GooglePayProcessorConfig | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [walletInput, setWalletInput] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [lookupPackages, setLookupPackages] = useState<GitHubPaymentServicePackage[]>([]);
  const [lookupRail, setLookupRail] = useState<LookupRailFilter>('all');
  const [lookupQuery, setLookupQuery] = useState<string>('');
  const [lookupLoading, setLookupLoading] = useState<boolean>(false);
  const [liveStarsLoaded, setLiveStarsLoaded] = useState<boolean>(false);
  const [searchLiveGitHub, setSearchLiveGitHub] = useState<boolean>(false);
  const [excludedCount, setExcludedCount] = useState<number>(0);

  // Company Onramps (No Application / No Sales Rep) & Pay-a-Person Checkout Builder
  const [companyData, setCompanyData] = useState<CompanyOnrampLookupResponse | null>(null);
  const [companyTierFilter, setCompanyTierFilter] = useState<
    'all' | 'self_serve_no_sales_rep' | 'application_or_kyb_required'
  >('self_serve_no_sales_rep');
  const [companyQuery, setCompanyQuery] = useState<string>('');
  const [companyLoading, setCompanyLoading] = useState<boolean>(false);

  const [personWallet, setPersonWallet] = useState<string>('');
  const [personAmountStr, setPersonAmountStr] = useState<string>('50');
  const [personCurrency, setPersonCurrency] = useState<FiatCurrency>('USD');
  const [personAsset, setPersonAsset] = useState<'SOL' | 'USDC'>('SOL');
  const [personQuote, setPersonQuote] = useState<QuoteResponse | null>(null);
  const [personQrUrl, setPersonQrUrl] = useState<string | null>(null);
  const [personSolanaPayUri, setPersonSolanaPayUri] = useState<string | null>(null);
  const [coinbaseCreating, setCoinbaseCreating] = useState<boolean>(false);
  const [coinbaseCheckoutUrl, setCoinbaseCheckoutUrl] = useState<string | null>(null);
  const [coinbaseSessionMsg, setCoinbaseSessionMsg] = useState<string | null>(null);

  const walletValid = useMemo(
    () => validateSolanaAddress(walletInput).valid,
    [walletInput]
  );

  const personWalletValid = useMemo(
    () => validateSolanaAddress(personWallet).valid,
    [personWallet]
  );
  const parsedPersonAmount = Number(personAmountStr);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, gpRes] = await Promise.all([
        solramp.listNoApplicationProviders({
          wallet: walletValid ? walletInput.trim() : undefined,
        }),
        solramp.getGooglePayConfig(),
      ]);
      setProviders(pkgRes.providers);
      setBlueprintSteps(pkgRes.blueprintSteps || []);
      setSummaryNote(pkgRes.industryReality);
      setGooglePayConfig(gpRes);
    } catch {
      // Transient fetch failure handled gracefully
    } finally {
      setLoading(false);
    }
  }, [walletInput, walletValid]);

  const loadGitHubPackages = useCallback(
    async (live = false, useGitHubSearch = false) => {
      setLookupLoading(true);
      try {
        const res = await solramp.lookupGitHubPaymentPackages({
          rail: lookupRail,
          q: lookupQuery,
          live,
          searchGitHub: useGitHubSearch,
        });
        setLookupPackages(res.packages);
        setExcludedCount(res.excludedCompanyReposCount ?? 0);
        if (live && res.liveMetadataFetched) {
          setLiveStarsLoaded(true);
        }
      } catch {
        // Keep existing package list if transient lookup fails
      } finally {
        setLookupLoading(false);
      }
    },
    [lookupRail, lookupQuery]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    loadGitHubPackages(liveStarsLoaded, searchLiveGitHub);
  }, [loadGitHubPackages, liveStarsLoaded, searchLiveGitHub]);

  // Fetch verified Company Onramp APIs & SDKs (No Application / No Sales Rep vs KYB)
  useEffect(() => {
    let cancelled = false;
    setCompanyLoading(true);
    solramp
      .lookupCompanyOnramps({
        wallet: personWalletValid ? personWallet.trim() : undefined,
        amount:
          Number.isFinite(parsedPersonAmount) && parsedPersonAmount > 0
            ? parsedPersonAmount
            : undefined,
        currency: personCurrency,
        tier: companyTierFilter,
        q: companyQuery,
      })
      .then((res) => {
        if (!cancelled) setCompanyData(res);
      })
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setCompanyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    personWallet,
    personWalletValid,
    parsedPersonAmount,
    personCurrency,
    companyTierFilter,
    companyQuery,
  ]);

  // Fetch live SOL quote & build real @solana/pay QR for paying a person
  useEffect(() => {
    setCoinbaseCheckoutUrl(null);
    setCoinbaseSessionMsg(null);
    if (!Number.isFinite(parsedPersonAmount) || parsedPersonAmount <= 0) {
      setPersonQuote(null);
    } else {
      let cancelled = false;
      solramp
        .getQuote({ fiatAmount: parsedPersonAmount, fiatCurrency: personCurrency })
        .then((q) => {
          if (!cancelled) setPersonQuote(q);
        })
        .catch(() => null);
      return () => {
        cancelled = true;
      };
    }
  }, [parsedPersonAmount, personCurrency, personWallet]);

  useEffect(() => {
    if (!personWalletValid) {
      setPersonSolanaPayUri(null);
      setPersonQrUrl(null);
      return;
    }
    try {
      const uri = createSolanaPayUrl({
        recipient: personWallet.trim(),
        amountSol: personAsset === 'SOL' ? personQuote?.solAmount : undefined,
        label: 'SolRamp Person Payment',
        message: 'Direct Solana Person Onramp Payment',
      });
      setPersonSolanaPayUri(uri);
      QRCode.toDataURL(uri, {
        width: 150,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then((url) => setPersonQrUrl(url))
        .catch(() => setPersonQrUrl(null));
    } catch {
      setPersonSolanaPayUri(null);
      setPersonQrUrl(null);
    }
  }, [personWallet, personWalletValid, personAsset, personQuote?.solAmount]);

  const handleLaunchCoinbaseSession = async () => {
    if (!personWalletValid) return;
    setCoinbaseCreating(true);
    setCoinbaseSessionMsg(null);
    setCoinbaseCheckoutUrl(null);
    try {
      const res = await solramp.createCoinbaseOnrampSession({
        destinationAddress: personWallet.trim(),
        purchaseCurrency: personAsset,
        fiatAmount:
          Number.isFinite(parsedPersonAmount) && parsedPersonAmount > 0
            ? parsedPersonAmount
            : undefined,
        fiatCurrency: personCurrency,
      });
      setCoinbaseCheckoutUrl(res.sessionUrl);
    } catch (err) {
      setCoinbaseSessionMsg(
        err instanceof Error ? err.message : 'Unable to initialize Coinbase session.'
      );
    } finally {
      setCoinbaseCreating(false);
    }
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const isMainnet = health?.cluster === 'mainnet-beta';
  const treasuryFunded =
    Boolean(health?.treasuryConfigured) && (health?.treasuryBalanceSol ?? 0) > 0;

  return (
    <div className="space-y-6">
      {/* 0A. Pay Any Person on Solana + Self-Serve Company Onramp Lookup */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              <Building2 className="w-5 h-5 text-teal-700" />
              Company Solana Onramp APIs &amp; SDKs (No Application / No Sales Rep)
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Verified comparison of instant self-serve developer portals vs KYB-gated enterprise ramps, with live person-to-wallet Solana checkout
            </p>
          </div>
          {companyData && (
            <span className="text-xs font-mono text-teal-700 font-medium">
              {companyData.selfServeCount} No-Sales-Rep · {companyData.kybRequiredCount} KYB-Gated
            </span>
          )}
        </div>

        {/* Pay a Person Live Recipient Checkout Builder */}
        <div className="p-6 border-b border-slate-200 bg-slate-50/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-teal-700" />
                Pay a Person in Solana Onramp (Real Recipient Link &amp; @solana/pay QR)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Paste any person&apos;s Solana wallet address to build real payment checkout links across self-serve company ramps or direct on-chain @solana/pay (zero simulation).
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('buy')}
              className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
            >
              Open Zero-Fee Self-Hosted Onramp
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Recipient Person Solana Wallet Address
              </label>
              <div className="relative">
                <Wallet className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={personWallet}
                  onChange={(e) => setPersonWallet(e.target.value)}
                  placeholder="Paste recipient Solana Base58 wallet..."
                  className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amount ({personCurrency})
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={personAmountStr}
                onChange={(e) => setPersonAmountStr(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Currency
              </label>
              <select
                value={personCurrency}
                onChange={(e) => setPersonCurrency(e.target.value as FiatCurrency)}
                className="w-full h-10 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Solana Asset
              </label>
              <select
                value={personAsset}
                onChange={(e) => setPersonAsset(e.target.value as 'SOL' | 'USDC')}
                className="w-full h-10 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
              >
                <option value="SOL">SOL</option>
                <option value="USDC">USDC (SPL)</option>
              </select>
            </div>
          </div>

          {personWallet.trim().length > 0 && !personWalletValid && (
            <p className="text-xs text-red-600">
              Enter a valid Solana Base58 public key address.
            </p>
          )}

          {personWalletValid && (
            <div className="p-4 rounded-lg border border-slate-200 bg-white grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
              <div className="lg:col-span-7 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-900">
                    Live Recipient Checkout Ready
                  </span>
                  {personQuote && personAsset === 'SOL' && (
                    <span className="font-mono text-teal-700">
                      ≈ {personQuote.solAmount.toFixed(6)} SOL @ ${personQuote.solPriceUsd.toFixed(2)}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {personSolanaPayUri && (
                    <a
                      href={personSolanaPayUri}
                      className="h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      Pay via @solana/pay Wallet
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleLaunchCoinbaseSession}
                    disabled={coinbaseCreating}
                    className="h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {coinbaseCreating ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Creating Coinbase Session...
                      </>
                    ) : (
                      'Mint Coinbase CDP Session'
                    )}
                  </button>
                  {(companyData?.packages || [])
                    .filter((pkg) => pkg.checkoutUrl)
                    .map((pkg) => (
                      <a
                        key={pkg.id}
                        href={pkg.checkoutUrl!}
                        target="_blank"
                        rel="noreferrer"
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        Open {pkg.companyName}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ))}
                </div>

                {coinbaseCheckoutUrl && (
                  <a
                    href={coinbaseCheckoutUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-800 underline"
                  >
                    Launch Live Coinbase Onramp URL
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {coinbaseSessionMsg && (
                  <p className="text-xs text-slate-600">
                    {coinbaseSessionMsg}{' '}
                    <a
                      href="https://portal.cdp.coinbase.com/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-700 underline font-medium"
                    >
                      Open portal.cdp.coinbase.com →
                    </a>
                  </p>
                )}
              </div>

              {personQrUrl && (
                <div className="lg:col-span-5 flex items-center gap-3 lg:justify-end">
                  <img
                    src={personQrUrl}
                    alt="Person Solana Pay QR"
                    className="w-24 h-24 rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="text-[11px] text-slate-600 space-y-1 max-w-[200px]">
                    <p className="font-semibold text-slate-900">Direct Wallet QR</p>
                    <p>Scan to pay this person directly on Solana Mainnet with zero middleman.</p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Filter & Search Bar for Company Packages */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'self_serve_no_sales_rep', label: 'No Sales Rep / Self-Serve' },
                { id: 'all', label: 'All Company Ramps' },
                { id: 'application_or_kyb_required', label: 'KYB / Application Required' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCompanyTierFilter(opt.id)}
                className={`h-8 px-3 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                  companyTierFilter === opt.id
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={companyQuery}
              onChange={(e) => setCompanyQuery(e.target.value)}
              placeholder="Search Coinbase, Onramper, Ramp, Apple Pay..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            />
          </div>
        </div>

        {companyLoading && !companyData ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading verified company onramp SDKs &amp; APIs...
          </div>
        ) : (
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
            {(companyData?.packages || []).map((pkg) => {
              const isSelfServe = pkg.onboardingTier === 'self_serve_no_sales_rep';
              return (
                <div
                  key={pkg.id}
                  className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          {pkg.companyName}
                        </h4>
                        <p className="font-mono text-xs text-teal-700 mt-0.5">
                          {pkg.packageName}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-mono font-medium shrink-0 ${
                          isSelfServe ? 'text-teal-700' : 'text-amber-700'
                        }`}
                      >
                        {isSelfServe ? 'No Sales Rep' : 'KYB Required'}
                      </span>
                    </div>

                    {pkg.installCommand && (
                      <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                        <code className="font-mono text-[11px] text-slate-800 truncate">
                          {pkg.installCommand}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy(pkg.id, pkg.installCommand!)}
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
                    )}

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
                        <span className="font-medium text-slate-800">Server Env:</span>{' '}
                        <span className="font-mono">
                          {pkg.configuredOnServer
                            ? 'Configured'
                            : pkg.requiredEnvVars.join(', ')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                    <div className="flex items-center gap-2">
                      <a
                        href={pkg.signupUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1"
                      >
                        Developer Portal
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <a
                        href={pkg.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1"
                      >
                        API Docs
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    {pkg.checkoutUrl && (
                      <a
                        href={pkg.checkoutUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1"
                      >
                        Launch Checkout
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 1. Self-Owned Solana Mainnet Readiness Matrix */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Own Solana Mainnet-Beta Onramp Architecture
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Self-hosted <code className="font-mono">@solramp/sdk</code> implementation — zero third-party onramp repos, zero sales reps, zero business APIs
            </p>
          </div>
          <span className="text-xs font-mono text-teal-700 font-medium">
            {isMainnet ? 'Cluster: mainnet-beta' : `Cluster: ${health?.cluster || 'mainnet-beta'}`}
          </span>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Mainnet Cluster & Treasury */}
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-teal-700" />
                  Mainnet Treasury
                </span>
                {treasuryFunded ? (
                  <CheckCircle2 className="w-4 h-4 text-teal-700" />
                ) : (
                  <XCircle className="w-4 h-4 text-amber-600" />
                )}
              </div>
              <p className="font-mono text-xs text-slate-900">
                {health?.treasuryConfigured
                  ? `${health.treasuryBalanceSol?.toFixed(4) ?? '0.0000'} SOL on ${health.cluster}`
                  : 'Treasury keypair not set'}
              </p>
              <p className="text-xs text-slate-600">
                Signs direct <code className="font-mono">SystemProgram.transfer</code> payouts on Solana Mainnet-Beta.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('treasury')}
              className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium text-center"
            >
              Configure Treasury
            </button>
          </div>

          {/* Google Pay Production Key */}
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-teal-700" />
                  Google Pay Production API
                </span>
                {googlePayConfig?.configured ? (
                  <CheckCircle2 className="w-4 h-4 text-teal-700" />
                ) : (
                  <XCircle className="w-4 h-4 text-amber-600" />
                )}
              </div>
              <p className="font-mono text-xs text-slate-900">
                {googlePayConfig?.configured
                  ? `PRODUCTION (${googlePayConfig.tokenizationType})`
                  : 'Merchant ID Setup Needed'}
              </p>
              <p className="text-xs text-slate-600">
                Generates your NIST P-256 ECv2 keypair and decrypts real ECv2 payloads directly in Node.js.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('webhooks')}
              className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium text-center"
            >
              Manage ECv2 Keys &amp; Secrets
            </button>
          </div>

          {/* Self-Owned Package */}
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <Package className="w-4 h-4 text-teal-700" />
                  @solramp/sdk Package
                </span>
                <CheckCircle2 className="w-4 h-4 text-teal-700" />
              </div>
              <p className="font-mono text-xs text-slate-900">
                packages/solramp-sdk (v1.2.0)
              </p>
              <p className="text-xs text-slate-600">
                Includes <code className="font-mono">MainnetOnrampEngine</code>, <code className="font-mono">FreeP2POnrampEngine</code>, and <code className="font-mono">@solana/pay</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('sdk')}
              className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-900 text-xs font-medium text-center"
            >
              Inspect SDK Sandbox
            </button>
          </div>
        </div>

        {summaryNote && (
          <div className="mx-6 mb-6 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <span>{summaryNote}</span>
          </div>
        )}
      </div>

      {/* 2. GitHub Open-Source Payment Services & Onramp SDK/API Lookup */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-teal-700" />
              GitHub Payment Services &amp; Onramp SDK/API Lookup
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Open-source GitHub SDKs, cryptographic specs, and ISO/banking protocol packages for every accepted payment rail — zero commercial website or company onramp packages
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSearchLiveGitHub((prev) => !prev)}
              disabled={lookupLoading}
              className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                searchLiveGitHub
                  ? 'border-teal-700 bg-teal-700 text-white'
                  : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              {searchLiveGitHub ? 'Live GitHub Search: ON' : 'Search Live GitHub API'}
            </button>
            <button
              type="button"
              onClick={() => loadGitHubPackages(true, searchLiveGitHub)}
              disabled={lookupLoading}
              className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              {lookupLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 text-teal-700" />
              )}
              {liveStarsLoaded ? 'Refresh Live GitHub Stars' : 'Fetch Live GitHub Stars'}
            </button>
          </div>
        </div>

        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                placeholder="Search GitHub repo, payment service, Go/Rust/TS, ISO..."
                className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            <span className="text-xs font-mono text-slate-600">
              {lookupPackages.length} open-source packages · 0 company/website packages
              {excludedCount > 0 ? ` (${excludedCount} commercial repos filtered)` : ''}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {RAIL_FILTER_OPTIONS.map((opt) => {
              const active = lookupRail === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLookupRail(opt.id)}
                  className={`h-8 px-3 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'border-teal-700 bg-teal-700 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {lookupLoading && lookupPackages.length === 0 ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Looking up open-source GitHub payment packages...
          </div>
        ) : lookupPackages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-600">
            No open-source GitHub packages match &ldquo;{lookupQuery}&rdquo; under the selected rail filter.
          </div>
        ) : (
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
            {lookupPackages.map((pkg) => (
              <div
                key={pkg.id}
                className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">
                        {pkg.name}
                      </h4>
                      <p className="font-mono text-xs text-teal-700 mt-0.5">
                        {pkg.githubRepo}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-[11px] font-mono text-slate-700 block">
                        {pkg.language} · {pkg.license}
                      </span>
                      {typeof pkg.liveStars === 'number' && (
                        <span className="text-[11px] font-mono text-amber-700 inline-flex items-center gap-1 mt-0.5">
                          <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                          {pkg.liveStars.toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="font-mono text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                    {pkg.packageManagerOrModule}
                  </p>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    {pkg.roleInOnramp}
                  </p>

                  {pkg.liveDescription && (
                    <p className="text-[11px] text-slate-500 italic">
                      GitHub: {pkg.liveDescription}
                    </p>
                  )}

                  <div className="text-[11px] text-slate-600 pt-1">
                    <span className="font-medium text-slate-800">Accepted Payment Services:</span>{' '}
                    {pkg.acceptedPaymentServices.join(', ')}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                  <span className="text-[11px] font-mono text-slate-500">
                    {pkg.category} · Non-Company OSS
                  </span>
                  <a
                    href={pkg.githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                  >
                    View GitHub Repo
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Step-by-Step Guide: How to Create & Run Your Own Solana Mainnet Onramp */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Code2 className="w-4 h-4 text-teal-700" />
              How to Implement Your Own Solana Mainnet Onramp
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              4-step implementation using your own <code className="font-mono">@solramp/sdk</code> &amp; <code className="font-mono">@solramp/sdk/server</code> modules
            </p>
          </div>
        </div>

        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading Mainnet implementation blueprint...
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {blueprintSteps.map((step) => (
              <div
                key={step.stepNumber}
                className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
              >
                <div className="lg:col-span-6 space-y-2">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs font-semibold text-teal-700">
                      STEP {step.stepNumber}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono text-xs text-slate-500">
                      {step.packageModule}
                    </span>
                  </div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    {step.title}
                  </h4>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {step.summary}
                  </p>
                  {step.envVars.length > 0 && (
                    <div className="pt-1 flex flex-wrap gap-1.5">
                      {step.envVars.map((envName) => (
                        <code
                          key={envName}
                          className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px] text-slate-800"
                        >
                          {envName}
                        </code>
                      ))}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-6 bg-slate-950 rounded-lg overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-400">
                      packages/solramp-sdk
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(step.stepNumber, step.codeSnippet)}
                      className="text-[11px] text-slate-300 hover:text-white inline-flex items-center gap-1"
                    >
                      {copiedId === step.stepNumber ? (
                        <Check className="w-3 h-3 text-teal-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedId === step.stepNumber ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="p-3.5 text-xs font-mono text-slate-100 leading-relaxed overflow-x-auto">
                    {step.codeSnippet}
                  </pre>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Installed Self-Owned Package Modules & @solana/pay Builder */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Installed Package Modules (Zero External Onramps)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Every active engine in this workspace — enter a Solana Mainnet wallet to preview a live <code className="font-mono">@solana/pay</code> URI
            </p>
          </div>
          <div className="relative w-full sm:w-80">
            <Wallet className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={walletInput}
              onChange={(e) => setWalletInput(e.target.value)}
              placeholder="Solana Base58 wallet for @solana/pay..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          {providers.map((provider) => (
            <div
              key={provider.id}
              className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-sm font-semibold text-slate-900">
                    {provider.name}
                  </h4>
                  <span className="text-[11px] font-mono text-teal-700 shrink-0">
                    Self-Owned
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-600">
                  {provider.packageOrProtocol}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {provider.notes}
                </p>
                <div className="text-[11px] text-slate-500 space-y-1 pt-1">
                  <div>
                    <span className="text-slate-700 font-medium">Rails:</span>{' '}
                    {provider.supportedMethods.join(', ')}
                  </div>
                  <div>
                    <span className="text-slate-700 font-medium">Solana:</span>{' '}
                    {provider.solanaSupport}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                {provider.githubUrl && (
                  <a
                    href={provider.githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                    Solana Foundation Repo
                  </a>
                )}
                {provider.id === 'solramp_mainnet_engine' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('buy')}
                    className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium ml-auto"
                  >
                    Open Self-Hosted Onramp
                  </button>
                )}
                {provider.id === 'google_pay_direct_ecv2' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('pos')}
                    className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium ml-auto"
                  >
                    Open Payment POS
                  </button>
                )}
                {provider.id === 'solramp_p2p' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('p2p')}
                    className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium ml-auto"
                  >
                    Open Free P2P Desk
                  </button>
                )}
                {provider.checkoutUrl && (
                  <a
                    href={provider.checkoutUrl}
                    className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 ml-auto"
                  >
                    Launch @solana/pay URI
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
