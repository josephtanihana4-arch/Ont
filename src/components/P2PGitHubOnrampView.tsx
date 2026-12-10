import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import {
  FreeP2POnrampEngine,
  P2P_PAYMENT_METHODS,
  createSolanaPayUrl,
  validateSolanaAddress,
  type FiatCurrency,
  type NoApplicationOnrampProvider,
  type P2POffer,
  type P2POrder,
  type P2PPaymentMethodId,
  type SolanaNetworkHealth,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';

interface P2PGitHubOnrampViewProps {
  health: SolanaNetworkHealth | null;
  operatorToken: string | null;
  onRefreshHealth: () => Promise<void>;
}

const p2pEngine = new FreeP2POnrampEngine();

export const P2PGitHubOnrampView: React.FC<P2PGitHubOnrampViewProps> = ({
  health,
  operatorToken,
  onRefreshHealth,
}) => {
  // Self-Owned Mainnet Module Lookup State
  const [lookupWallet, setLookupWallet] = useState<string>('');
  const [lookupAmount, setLookupAmount] = useState<string>('100');
  const [lookupCurrency, setLookupCurrency] = useState<FiatCurrency>('USD');
  const [providers, setProviders] = useState<NoApplicationOnrampProvider[]>([]);
  const [realityNote, setRealityNote] = useState<string | null>(null);
  const [loadingProviders, setLoadingProviders] = useState<boolean>(true);

  // FreeP2POnrampEngine State
  const [offers, setOffers] = useState<P2POffer[]>([]);
  const [orders, setOrders] = useState<P2POrder[]>([]);
  const [p2pLoading, setP2pLoading] = useState<boolean>(false);
  const [p2pError, setP2pError] = useState<string | null>(null);

  // Post Seller Offer Form
  const [sellerName, setSellerName] = useState<string>('');
  const [sellerWallet, setSellerWallet] = useState<string>('');
  const [offerCurrency, setOfferCurrency] = useState<FiatCurrency>('USD');
  const [offerMethod, setOfferMethod] = useState<P2PPaymentMethodId>('zelle');
  const [minAmount, setMinAmount] = useState<string>('20');
  const [maxAmount, setMaxAmount] = useState<string>('1000');
  const [availableSol, setAvailableSol] = useState<string>('5');
  const [paymentInstructions, setPaymentInstructions] = useState<string>('');
  const [creatingOffer, setCreatingOffer] = useState<boolean>(false);

  // Create Buyer Order Form
  const [selectedOfferId, setSelectedOfferId] = useState<string>('');
  const [buyerWallet, setBuyerWallet] = useState<string>('');
  const [buyFiatAmount, setBuyFiatAmount] = useState<string>('50');
  const [creatingOrder, setCreatingOrder] = useState<boolean>(false);

  // Active Order Settlement State
  const [paymentRefByOrder, setPaymentRefByOrder] = useState<Record<string, string>>({});
  const [txSigByOrder, setTxSigByOrder] = useState<Record<string, string>>({});
  const [orderActionLoading, setOrderActionLoading] = useState<string | null>(null);
  const [orderQrMap, setOrderQrMap] = useState<Record<string, string>>({});

  const lookupWalletValid = useMemo(
    () => validateSolanaAddress(lookupWallet).valid,
    [lookupWallet]
  );

  const loadProviders = useCallback(async () => {
    setLoadingProviders(true);
    try {
      const res = await solramp.listNoApplicationProviders({
        wallet: lookupWalletValid ? lookupWallet.trim() : undefined,
        amount: Number(lookupAmount) > 0 ? Number(lookupAmount) : undefined,
        currency: lookupCurrency,
      });
      setProviders(res.providers);
      setRealityNote(res.industryReality);
    } catch {
      // Ignore transient errors
    } finally {
      setLoadingProviders(false);
    }
  }, [lookupWallet, lookupWalletValid, lookupAmount, lookupCurrency]);

  const loadP2PData = useCallback(async () => {
    setP2pLoading(true);
    try {
      const [off, ord] = await Promise.all([
        p2pEngine.listOffers(),
        p2pEngine.listOrders(),
      ]);
      setOffers(off);
      setOrders(ord);
      if (!selectedOfferId && off.length > 0) {
        setSelectedOfferId(off[0].id);
      }
    } catch {
      // Ignore
    } finally {
      setP2pLoading(false);
    }
  }, [selectedOfferId]);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  useEffect(() => {
    loadP2PData();
  }, [loadP2PData]);

  // Generate @solana/pay QRs for buyer_paid P2P orders so seller can release from any wallet
  useEffect(() => {
    const unpaidOrPaid = orders.filter((o) => o.status === 'buyer_paid');
    for (const order of unpaidOrPaid) {
      if (orderQrMap[order.id]) continue;
      try {
        const uri = createSolanaPayUrl({
          recipient: order.buyerWallet,
          amountSol: order.solAmount,
          label: 'SolRamp Free P2P Release',
          message: `P2P Order ${order.id}`,
          memo: order.id,
        });
        QRCode.toDataURL(uri, { width: 140, margin: 1 })
          .then((url) =>
            setOrderQrMap((prev) => ({
              ...prev,
              [order.id]: url,
            }))
          )
          .catch(() => null);
      } catch {
        // Ignore invalid wallet
      }
    }
  }, [orders, orderQrMap]);

  const handleCreateOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    setP2pError(null);
    setCreatingOffer(true);
    try {
      const created = await p2pEngine.createOffer({
        sellerName: sellerName.trim(),
        sellerWallet: sellerWallet.trim(),
        fiatCurrency: offerCurrency,
        paymentMethod: offerMethod,
        minAmount: Number(minAmount),
        maxAmount: Number(maxAmount),
        availableSol: Number(availableSol),
        paymentInstructions: paymentInstructions.trim(),
      });
      setOffers((prev) => [created, ...prev]);
      setSelectedOfferId(created.id);
      setSellerName('');
      setPaymentInstructions('');
    } catch (err) {
      setP2pError(err instanceof Error ? err.message : 'Failed to create P2P offer.');
    } finally {
      setCreatingOffer(false);
    }
  };

  const handleCreateP2POrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOfferId) return;
    setP2pError(null);
    setCreatingOrder(true);
    try {
      const order = await p2pEngine.createOrder({
        offerId: selectedOfferId,
        buyerWallet: buyerWallet.trim(),
        fiatAmount: Number(buyFiatAmount),
      });
      setOrders((prev) => [order, ...prev]);
    } catch (err) {
      setP2pError(err instanceof Error ? err.message : 'Failed to create P2P order.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleConfirmP2PPayment = async (orderId: string) => {
    const ref = (paymentRefByOrder[orderId] || '').trim();
    if (!ref) {
      setP2pError('Enter your P2P transfer reference ID (e.g. Zelle/Revolut confirmation).');
      return;
    }
    setP2pError(null);
    setOrderActionLoading(orderId);
    try {
      const updated = await p2pEngine.confirmPayment(orderId, ref);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    } catch (err) {
      setP2pError(err instanceof Error ? err.message : 'Failed to confirm payment.');
    } finally {
      setOrderActionLoading(null);
    }
  };

  const handleReleaseP2PSol = async (orderId: string, useTreasury: boolean) => {
    setP2pError(null);
    setOrderActionLoading(orderId);
    try {
      const txSig = useTreasury ? undefined : (txSigByOrder[orderId] || '').trim();
      if (!useTreasury && !txSig) {
        throw new Error(
          'Paste the confirmed Solana txSignature from your wallet transfer, or unlock Operator Treasury.'
        );
      }
      const updated = await p2pEngine.releaseSol(
        orderId,
        useTreasury ? operatorToken || undefined : undefined,
        txSig
      );
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      await Promise.all([loadP2PData(), onRefreshHealth()]);
    } catch (err) {
      setP2pError(err instanceof Error ? err.message : 'Failed to release SOL.');
    } finally {
      setOrderActionLoading(null);
    }
  };

  const availableOfferMethods = useMemo(
    () =>
      P2P_PAYMENT_METHODS.filter((m) =>
        m.supportedCurrencies.includes(offerCurrency)
      ),
    [offerCurrency]
  );

  useEffect(() => {
    if (
      availableOfferMethods.length > 0 &&
      !availableOfferMethods.some((m) => m.id === offerMethod)
    ) {
      setOfferMethod(availableOfferMethods[0].id);
    }
  }, [availableOfferMethods, offerMethod]);

  return (
    <div className="space-y-6">
      {/* 1. Self-Owned Mainnet Package Modules */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Self-Owned P2P &amp; Solana Mainnet Package Modules
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Zero third-party onramp companies, zero sales reps, and zero external commercial APIs
            </p>
          </div>

          <span className="text-xs font-mono text-teal-700 font-medium">
            @solramp/sdk · @solana/pay
          </span>
        </div>

        <div className="p-6 space-y-5">
          {/* Dynamic URI / Provider Lookup Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Recipient Solana Wallet (builds live @solana/pay &amp; checkout URIs)
              </label>
              <div className="relative">
                <Wallet className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={lookupWallet}
                  onChange={(e) => setLookupWallet(e.target.value)}
                  placeholder="Paste Solana Base58 address..."
                  className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amount
              </label>
              <input
                type="number"
                min={1}
                value={lookupAmount}
                onChange={(e) => setLookupAmount(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Currency
              </label>
              <select
                value={lookupCurrency}
                onChange={(e) => setLookupCurrency(e.target.value as FiatCurrency)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs bg-white"
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
          </div>

          {realityNote && (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <span>{realityNote}</span>
            </div>
          )}

          {loadingProviders ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading verified GitHub &amp; npm packages...
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {providers.map((provider) => (
                <div
                  key={provider.id}
                  className="p-4 rounded-lg border border-slate-200 bg-white flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        {provider.name}
                      </h3>
                      <span className="text-[11px] font-mono text-teal-700 shrink-0">
                        No Sales Rep
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Package className="w-3.5 h-3.5 text-teal-700" />
                        {provider.npmPackage || 'Direct Protocol'}
                      </span>
                      <span>·</span>
                      <span>
                        Self-Owned / Permissionless
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {provider.notes}
                    </p>

                    <div className="space-y-1 text-[11px] text-slate-500 pt-1">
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
                    {provider.checkoutUrl && (
                      <a
                        href={provider.checkoutUrl}
                        className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 ml-auto"
                      >
                        Launch @solana/pay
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

      {/* 2. Self-Hosted FreeP2POnrampEngine (Zero Company Onramp, Zero Sales Rep) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Post a P2P Offer */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl">
          <div className="px-6 py-5 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-700" />
              Post Peer-to-Peer SOL Liquidity Offer
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Powered by <code className="font-mono">FreeP2POnrampEngine</code> in <code className="font-mono">@solramp/sdk</code> — zero corporate intermediary
            </p>
          </div>

          <form onSubmit={handleCreateOffer} className="p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Seller Handle
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={sellerName}
                  onChange={(e) => setSellerName(e.target.value)}
                  placeholder="e.g. AlexSOL"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Available SOL
                </label>
                <input
                  type="number"
                  required
                  step="0.01"
                  min={0.01}
                  value={availableSol}
                  onChange={(e) => setAvailableSol(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-700">
                  Seller Solana Wallet
                </label>
                {health?.treasuryPublicKey && (
                  <button
                    type="button"
                    onClick={() => setSellerWallet(health.treasuryPublicKey!)}
                    className="text-[11px] font-medium text-teal-700 hover:underline"
                  >
                    Use Treasury Address
                  </button>
                )}
              </div>
              <input
                type="text"
                required
                value={sellerWallet}
                onChange={(e) => setSellerWallet(e.target.value)}
                placeholder="Seller Solana Base58 address..."
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Currency
                </label>
                <select
                  value={offerCurrency}
                  onChange={(e) => setOfferCurrency(e.target.value as FiatCurrency)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs bg-white"
                >
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  P2P Payment Rail
                </label>
                <select
                  value={offerMethod}
                  onChange={(e) => setOfferMethod(e.target.value as P2PPaymentMethodId)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs bg-white"
                >
                  {availableOfferMethods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Min ({offerCurrency})
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={minAmount}
                  onChange={(e) => setMinAmount(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Max ({offerCurrency})
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={maxAmount}
                  onChange={(e) => setMaxAmount(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Direct Payment Instructions (Zelle email, $cashtag, IBAN, or cash spot)
              </label>
              <input
                type="text"
                required
                minLength={5}
                value={paymentInstructions}
                onChange={(e) => setPaymentInstructions(e.target.value)}
                placeholder="e.g. Zelle to pay@domain.com with order ID in memo"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs"
              />
            </div>

            <button
              type="submit"
              disabled={creatingOffer}
              className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center justify-center gap-2"
            >
              {creatingOffer ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              Publish Zero-Fee P2P Offer
            </button>
          </form>
        </div>

        {/* Active P2P Marketplace & Orders */}
        <div className="xl:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl">
            <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Live P2P Offers &amp; Direct Order Execution
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Buy SOL directly from peers using Zelle, Revolut, SEPA Instant, Cash App, or Cash
                </p>
              </div>
              <button
                type="button"
                onClick={loadP2PData}
                className="h-8 px-3 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${p2pLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="p-6 space-y-5">
              {p2pError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{p2pError}</span>
                </div>
              )}

              {offers.length === 0 ? (
                <div className="p-6 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-center space-y-1.5">
                  <p className="text-sm font-medium text-slate-900">
                    No active P2P offers posted yet
                  </p>
                  <p className="text-xs text-slate-600">
                    Post a real P2P liquidity offer on the left to start matching direct peer-to-peer fiat-to-SOL trades without any corporate onramp.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleCreateP2POrder} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {offers.map((offer) => {
                      const active = offer.id === selectedOfferId;
                      const methodLabel =
                        P2P_PAYMENT_METHODS.find((m) => m.id === offer.paymentMethod)?.name ||
                        offer.paymentMethod;
                      return (
                        <button
                          key={offer.id}
                          type="button"
                          onClick={() => setSelectedOfferId(offer.id)}
                          className={`text-left p-3.5 rounded-lg border transition-colors space-y-1.5 ${
                            active
                              ? 'border-teal-600 bg-teal-50/40'
                              : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-900">
                              {offer.sellerName}
                            </span>
                            <span className="font-mono tabular-nums text-teal-700 font-medium">
                              {offer.availableSol.toFixed(4)} SOL
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">{methodLabel}</p>
                          <p className="text-[11px] font-mono text-slate-500">
                            Limits {offer.minAmount}–{offer.maxAmount} {offer.fiatCurrency} · Spot ${offer.pricePerSolUsd.toFixed(2)}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-slate-200">
                    <div className="sm:col-span-6">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Buyer Solana Recipient Wallet
                      </label>
                      <input
                        type="text"
                        required
                        value={buyerWallet}
                        onChange={(e) => setBuyerWallet(e.target.value)}
                        placeholder="Buyer Solana Base58 address..."
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Fiat Amount
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        step="0.01"
                        value={buyFiatAmount}
                        onChange={(e) => setBuyFiatAmount(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-3 flex items-end">
                      <button
                        type="submit"
                        disabled={creatingOrder || !selectedOfferId}
                        className="w-full h-10 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 text-white text-xs font-medium flex items-center justify-center gap-1.5"
                      >
                        {creatingOrder ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          'Buy P2P SOL'
                        )}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* Active P2P Orders List */}
              {orders.length > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Active P2P Trades ({orders.length})
                  </h4>
                  {orders.map((order) => (
                    <div
                      key={order.id}
                      className="p-4 rounded-lg border border-slate-200 bg-slate-50 space-y-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold text-slate-900">
                            {order.id}
                          </span>
                          <span className="text-slate-400 mx-2">·</span>
                          <span className="font-mono tabular-nums text-slate-800">
                            {order.solAmount.toFixed(6)} SOL ({order.fiatAmount.toFixed(2)}{' '}
                            {order.fiatCurrency})
                          </span>
                        </div>
                        <span className="font-mono font-medium text-teal-700">
                          {order.status}
                        </span>
                      </div>

                      <div className="text-slate-600 space-y-1">
                        <div>
                          <span className="font-medium text-slate-800">Instructions:</span>{' '}
                          {order.paymentInstructions}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          Buyer: {order.buyerWallet}
                        </div>
                      </div>

                      {order.status === 'created' && (
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={paymentRefByOrder[order.id] || ''}
                            onChange={(e) =>
                              setPaymentRefByOrder((prev) => ({
                                ...prev,
                                [order.id]: e.target.value,
                              }))
                            }
                            placeholder="Enter P2P transfer trace / reference..."
                            className="flex-1 h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                          />
                          <button
                            type="button"
                            disabled={orderActionLoading === order.id}
                            onClick={() => handleConfirmP2PPayment(order.id)}
                            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-medium whitespace-nowrap"
                          >
                            Confirm Sent
                          </button>
                        </div>
                      )}

                      {order.status === 'buyer_paid' && (
                        <div className="space-y-3 pt-2 border-t border-slate-200">
                          <p className="text-slate-700">
                            Buyer reference:{' '}
                            <span className="font-mono font-medium text-slate-900">
                              {order.buyerPaymentRef}
                            </span>
                          </p>
                          <div className="flex flex-col sm:flex-row gap-3 items-start">
                            {orderQrMap[order.id] && (
                              <img
                                src={orderQrMap[order.id]}
                                alt="Solana Pay P2P Release QR"
                                className="w-24 h-24 rounded-md border border-slate-200 bg-white shrink-0"
                              />
                            )}
                            <div className="flex-1 w-full space-y-2">
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={txSigByOrder[order.id] || ''}
                                  onChange={(e) =>
                                    setTxSigByOrder((prev) => ({
                                      ...prev,
                                      [order.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Paste confirmed Solana txSignature from wallet..."
                                  className="flex-1 h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={orderActionLoading === order.id}
                                  onClick={() => handleReleaseP2PSol(order.id, false)}
                                  className="h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-medium whitespace-nowrap"
                                >
                                  Verify Tx
                                </button>
                              </div>
                              {operatorToken && (
                                <button
                                  type="button"
                                  disabled={orderActionLoading === order.id}
                                  onClick={() => handleReleaseP2PSol(order.id, true)}
                                  className="w-full h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium inline-flex items-center justify-center gap-1.5"
                                >
                                  <Send className="w-3.5 h-3.5" />
                                  Release SOL from Operator Treasury
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                      {order.status === 'released' && order.explorerUrl && (
                        <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                          <span className="inline-flex items-center gap-1.5 text-teal-700 font-medium">
                            <CheckCircle2 className="w-4 h-4" />
                            Released On-Chain
                          </span>
                          <a
                            href={order.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-teal-700 hover:underline inline-flex items-center gap-1"
                          >
                            {order.txSignature?.slice(0, 12)}...
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
