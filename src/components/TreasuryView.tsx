import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Coins,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  Send,
  Shield,
} from 'lucide-react';
import type { OnrampOrder, SolanaNetworkHealth } from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';
import { OrderStatusText } from '@/src/components/BuySolView';

interface TreasuryViewProps {
  health: SolanaNetworkHealth | null;
  orders: OnrampOrder[];
  operatorToken: string | null;
  onOperatorAuthenticated: (token: string) => void;
  onRefreshHealth: () => Promise<void>;
  onOrderUpdated: (order: OnrampOrder) => void;
}

interface AuthStatus {
  envConfigured: boolean;
  claimed: boolean;
  requiresSetup: boolean;
}

export const TreasuryView: React.FC<TreasuryViewProps> = ({
  health,
  orders,
  operatorToken,
  onOperatorAuthenticated,
  onRefreshHealth,
  onOrderUpdated,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [treasuryActionLoading, setTreasuryActionLoading] = useState(false);
  const [treasuryNotice, setTreasuryNotice] = useState<{
    type: 'success' | 'error';
    message: string;
    explorerUrl?: string | null;
  } | null>(null);

  const [settlingOrderId, setSettlingOrderId] = useState<string | null>(null);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [generatedKeypair, setGeneratedKeypair] = useState<{
    publicKey: string;
    secretKeyBase58: string;
    activatedOnServer: boolean;
    envOverrideActive: boolean;
    cluster: string;
    airdropExplorerUrl: string | null;
    airdropError: string | null;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  useEffect(() => {
    fetch('/api/v1/operator/auth-status')
      .then((r) => r.json())
      .then((data: AuthStatus) => setAuthStatus(data))
      .catch(() => null);
  }, [operatorToken]);

  const handleOperatorAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const endpoint = authStatus?.requiresSetup
        ? '/api/v1/operator/setup'
        : '/api/v1/operator/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Authentication failed.');
      }
      setPasscodeInput('');
      onOperatorAuthenticated(data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleInitDevnetTreasury = async () => {
    if (!operatorToken) return;
    setTreasuryActionLoading(true);
    setTreasuryNotice(null);
    try {
      const res = await fetch('/api/v1/operator/treasury/init-devnet', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as {
        treasuryPublicKey?: string;
        treasuryBalanceSol?: number;
        airdropExplorerUrl?: string | null;
        airdropError?: string | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to initialize Devnet treasury.');
      }
      await onRefreshHealth();
      setTreasuryNotice({
        type: data.airdropError ? 'error' : 'success',
        message: data.airdropError
          ? `Treasury created (${data.treasuryPublicKey}). ${data.airdropError}`
          : `Devnet treasury funded with ${data.treasuryBalanceSol?.toFixed(4)} SOL.`,
        explorerUrl: data.airdropExplorerUrl,
      });
    } catch (err) {
      setTreasuryNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Treasury initialization failed.',
      });
    } finally {
      setTreasuryActionLoading(false);
    }
  };

  const handleAirdropDevnet = async () => {
    if (!operatorToken) return;
    setTreasuryActionLoading(true);
    setTreasuryNotice(null);
    try {
      const res = await fetch('/api/v1/operator/treasury/airdrop-devnet', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as {
        treasuryBalanceSol?: number;
        airdropExplorerUrl?: string | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Devnet faucet request failed.');
      }
      await onRefreshHealth();
      setTreasuryNotice({
        type: 'success',
        message: `Airdropped 1.0000 SOL. Treasury balance: ${data.treasuryBalanceSol?.toFixed(4)} SOL.`,
        explorerUrl: data.airdropExplorerUrl,
      });
    } catch (err) {
      setTreasuryNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Faucet request failed.',
      });
    } finally {
      setTreasuryActionLoading(false);
    }
  };

  const handleGenerateTreasuryKeypair = async () => {
    if (!operatorToken) return;
    setTreasuryActionLoading(true);
    setTreasuryNotice(null);
    try {
      const res = await fetch('/api/v1/operator/treasury/generate-keypair', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as {
        publicKey?: string;
        secretKeyBase58?: string;
        cluster?: string;
        activatedOnServer?: boolean;
        envOverrideActive?: boolean;
        treasuryBalanceSol?: number | null;
        airdropExplorerUrl?: string | null;
        airdropError?: string | null;
        error?: string;
      };
      if (!res.ok || !data.publicKey || !data.secretKeyBase58) {
        throw new Error(data.error || 'Failed to generate Solana treasury secret key.');
      }
      setGeneratedKeypair({
        publicKey: data.publicKey,
        secretKeyBase58: data.secretKeyBase58,
        activatedOnServer: Boolean(data.activatedOnServer),
        envOverrideActive: Boolean(data.envOverrideActive),
        cluster: data.cluster || 'mainnet-beta',
        airdropExplorerUrl: data.airdropExplorerUrl ?? null,
        airdropError: data.airdropError ?? null,
      });
      await onRefreshHealth();
      setTreasuryNotice({
        type: 'success',
        message: data.activatedOnServer
          ? `Generated & activated Solana treasury keypair (${data.publicKey.slice(0, 8)}...${data.publicKey.slice(-6)}). Save SOLANA_TREASURY_SECRET_KEY in Secrets to persist across restarts.`
          : `Generated standalone Solana treasury keypair (${data.publicKey.slice(0, 8)}...${data.publicKey.slice(-6)}). Existing SOLANA_TREASURY_SECRET_KEY env secret remains active.`,
        explorerUrl: data.airdropExplorerUrl,
      });
    } catch (err) {
      setTreasuryNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Keypair generation failed.',
      });
    } finally {
      setTreasuryActionLoading(false);
    }
  };

  const handleSettleOrder = async (orderId: string) => {
    if (!operatorToken) return;
    setSettlingOrderId(orderId);
    setSettleError(null);
    try {
      const settled = await solramp.settleOrder(orderId, operatorToken);
      onOrderUpdated(settled);
      await onRefreshHealth();
    } catch (err) {
      setSettleError(err instanceof Error ? err.message : 'On-chain settlement failed.');
      try {
        const latest = await solramp.getOrder(orderId);
        onOrderUpdated(latest);
      } catch {
        // Ignore
      }
    } finally {
      setSettlingOrderId(null);
    }
  };

  if (!operatorToken) {
    return (
      <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {authStatus?.requiresSetup
                ? 'Claim Operator Settlement Access'
                : 'Operator Settlement Sign-In'}
            </h2>
            <p className="text-sm text-slate-600 mt-1 leading-relaxed">
              {authStatus?.requiresSetup
                ? 'Set an operator passcode (minimum 8 characters) to protect treasury operations and real on-chain SOL transfers. For production, configure ONRAMP_OPERATOR_PASSCODE in Secrets.'
                : 'Enter the operator passcode to manage the Solana treasury wallet and approve real on-chain settlements.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleOperatorAuth} className="space-y-4">
          <div>
            <label
              htmlFor="operator-passcode"
              className="block text-sm font-medium text-slate-800 mb-1.5"
            >
              {authStatus?.requiresSetup ? 'Create Operator Passcode' : 'Operator Passcode'}
            </label>
            <input
              id="operator-passcode"
              type="password"
              required
              minLength={8}
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full h-11 px-3.5 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          {authError && (
            <p className="text-xs text-red-600 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {authError}
            </p>
          )}

          <button
            type="submit"
            disabled={authLoading}
            className="w-full h-11 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            {authLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Verifying...
              </>
            ) : authStatus?.requiresSetup ? (
              'Claim Operator Access'
            ) : (
              'Unlock Settlement Desk'
            )}
          </button>
        </form>
      </div>
    );
  }

  const pendingOrders = orders.filter((o) => o.status !== 'settled');

  return (
    <div className="space-y-6">
      {/* Treasury Status Panel */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Solana Settlement Treasury
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Direct `@solana/web3.js` SystemProgram settlement wallet · Private keys remain on server
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleGenerateTreasuryKeypair}
              disabled={treasuryActionLoading}
              className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              {treasuryActionLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeyRound className="w-3.5 h-3.5" />
              )}
              Generate Treasury Secret Key
            </button>
            {health?.cluster === 'devnet' && !health.treasuryConfigured && (
              <button
                type="button"
                onClick={handleInitDevnetTreasury}
                disabled={treasuryActionLoading}
                className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
              >
                {treasuryActionLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5" />
                )}
                Initialize Devnet Treasury
              </button>
            )}
            {health?.cluster === 'devnet' && health.treasuryConfigured && (
              <button
                type="button"
                onClick={handleAirdropDevnet}
                disabled={treasuryActionLoading}
                className="h-9 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
              >
                {treasuryActionLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Coins className="w-3.5 h-3.5" />
                )}
                Request 1 Devnet SOL
              </button>
            )}
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <p className="text-xs text-slate-500">Active Cluster &amp; Slot</p>
            <p className="text-base font-semibold text-slate-900 mt-1">
              {health?.cluster === 'mainnet-beta' ? 'Mainnet-Beta (Real SOL)' : 'Solana Devnet'}
            </p>
            <p className="text-xs font-mono tabular-nums text-slate-600 mt-1">
              Slot {health?.slot ? health.slot.toLocaleString() : '—'}
            </p>
          </div>

          <div>
            <p className="text-xs text-slate-500">Treasury Public Address</p>
            {health?.treasuryPublicKey ? (
              <div className="mt-1 space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(health.treasuryPublicKey!);
                    setCopiedKey(true);
                    setTimeout(() => setCopiedKey(false), 1500);
                  }}
                  className="font-mono text-sm text-slate-900 hover:text-teal-700 inline-flex items-center gap-1.5 break-all text-left"
                >
                  {health.treasuryPublicKey.slice(0, 12)}...
                  {health.treasuryPublicKey.slice(-10)}
                  <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </button>
                <p className="text-xs text-slate-500">
                  {copiedKey
                    ? 'Copied treasury address'
                    : health.treasurySource === 'env_secret'
                      ? 'Loaded from SOLANA_TREASURY_SECRET_KEY'
                      : health.treasurySource === 'generated_keypair'
                        ? 'Generated Package Keypair (in-memory)'
                        : 'Ephemeral Devnet Keypair'}
                </p>
              </div>
            ) : (
              <p className="text-sm text-amber-700 mt-1 font-medium">
                Not initialized
              </p>
            )}
          </div>

          <div>
            <p className="text-xs text-slate-500">Live On-Chain Liquidity</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {health?.treasuryBalanceSol !== null && health?.treasuryBalanceSol !== undefined
                ? `${health.treasuryBalanceSol.toFixed(6)} SOL`
                : '—'}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {health?.cluster === 'mainnet-beta'
                ? 'Set SOLANA_TREASURY_SECRET_KEY & SOLANA_RPC_URL in Secrets'
                : 'Switch SOLANA_NETWORK=mainnet-beta in Secrets for Mainnet SOL'}
            </p>
          </div>
        </div>

        {treasuryNotice && (
          <div
            className={`mx-6 mb-6 p-3.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
              treasuryNotice.type === 'success'
                ? 'bg-teal-50 border-teal-200 text-teal-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span className="flex items-center gap-2">
              {treasuryNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              {treasuryNotice.message}
            </span>
            {treasuryNotice.explorerUrl && (
              <a
                href={treasuryNotice.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline inline-flex items-center gap-1"
              >
                Explorer Tx
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}

        {generatedKeypair && (
          <div className="mx-6 mb-6 p-4 rounded-lg border border-amber-200 bg-amber-50 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-amber-950">
                One-Time Treasury Secret Key (Generated via @solramp/sdk)
              </span>
              <button
                type="button"
                onClick={() => setGeneratedKeypair(null)}
                className="text-xs font-medium text-amber-900 hover:underline"
              >
                Dismiss
              </button>
            </div>
            <p className="text-xs text-amber-900 leading-relaxed">
              Copy and store this Base58 secret key in <span className="font-mono">SOLANA_TREASURY_SECRET_KEY</span> (Settings → Secrets). It is never persisted in browser storage or returned again on GET requests.
            </p>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 p-2.5 rounded-md bg-white border border-amber-200">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500">Public Address (Fund with SOL)</div>
                  <div className="font-mono text-xs text-slate-900 break-all">
                    {generatedKeypair.publicKey}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 p-2.5 rounded-md bg-white border border-amber-200">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500">SOLANA_TREASURY_SECRET_KEY (Base58)</div>
                  <div className="font-mono text-xs text-slate-900 break-all">
                    {generatedKeypair.secretKeyBase58}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(generatedKeypair.secretKeyBase58);
                    setCopiedSecret(true);
                    setTimeout(() => setCopiedSecret(false), 1800);
                  }}
                  className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedSecret ? 'Copied' : 'Copy Secret'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Pending On-Chain Settlement Queue */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Pending Settlement Queue
            </h3>
            <p className="text-sm text-slate-600 mt-0.5">
              Verify buyer fiat receipt and execute real Solana `SystemProgram.transfer`
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {pendingOrders.length} awaiting settlement
          </span>
        </div>

        {settleError && (
          <div className="mx-6 mt-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{settleError}</span>
          </div>
        )}

        {pendingOrders.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Shield className="w-6 h-6 text-slate-400 mx-auto" />
            <p className="text-sm font-medium text-slate-900">
              No pending orders to settle
            </p>
            <p className="text-xs text-slate-600">
              Create an order in Buy SOL (Onramp) and submit a payment confirmation reference to settle it on-chain.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-3 px-6 font-medium">Reference</th>
                  <th className="py-3 px-4 font-medium">Recipient Wallet</th>
                  <th className="py-3 px-4 font-medium">Payment Rail &amp; Receipt</th>
                  <th className="py-3 px-4 font-medium text-right">Fiat Paid</th>
                  <th className="py-3 px-4 font-medium text-right">SOL Output</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-6 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {pendingOrders.map((order) => (
                  <tr key={order.id} className="hover:bg-slate-50">
                    <td className="py-3.5 px-6 font-mono text-xs text-slate-900 whitespace-nowrap">
                      {order.referenceCode}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {order.destinationWallet.slice(0, 6)}...
                      {order.destinationWallet.slice(-6)}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      <div className="font-medium text-slate-900">
                        {order.paymentInstructions.railName}
                      </div>
                      <div className="font-mono text-slate-500">
                        {order.buyerPaymentReceipt || 'Receipt not submitted yet'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-900 text-right whitespace-nowrap">
                      {order.fiatAmount.toFixed(2)} {order.fiatCurrency}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-xs font-semibold text-slate-900 text-right whitespace-nowrap">
                      {order.solAmount.toFixed(6)} SOL
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <OrderStatusText status={order.status} />
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={settlingOrderId === order.id || !health?.treasuryConfigured}
                        onClick={() => handleSettleOrder(order.id)}
                        className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                      >
                        {settlingOrderId === order.id ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Sending SOL...
                          </>
                        ) : (
                          <>
                            <Send className="w-3.5 h-3.5" />
                            Send SOL On-Chain
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
