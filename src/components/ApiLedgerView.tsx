import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Search,
  Server,
} from 'lucide-react';
import type { OnrampOrder, OrderStatus } from '@/packages/solramp-sdk/src/index';
import { OrderStatusText } from '@/src/components/BuySolView';

interface ApiLedgerViewProps {
  orders: OnrampOrder[];
  onSelectOrder: (order: OnrampOrder) => void;
  onCreateNewOrder: () => void;
}

const API_ENDPOINTS = [
  {
    method: 'GET',
    path: '/api/v1/health',
    auth: 'Public',
    description:
      'Returns live Solana cluster slot, block height, SOL market spot price, and treasury public address & balance.',
  },
  {
    method: 'GET',
    path: '/api/v1/rails',
    auth: 'Public',
    description:
      'Lists all zero-fee payment methods (FedNow/ACH, SEPA Instant, Direct Debit, Mobile Pay, Wire, P2P Instant).',
  },
  {
    method: 'GET',
    path: '/api/v1/quote?amount=100&currency=USD',
    auth: 'Public',
    description:
      'Computes exact zero-fee SOL output and lamports at live market spot price with $0.00 fee and $0.00 spread.',
  },
  {
    method: 'GET',
    path: '/api/v1/solana/wallet/:address',
    auth: 'Public',
    description:
      'Validates a Base58 Solana public key via @solana/web3.js and fetches live SOL balance and recent signatures.',
  },
  {
    method: 'GET',
    path: '/api/v1/google-pay/config',
    auth: 'Public',
    description:
      'Returns whether native PRODUCTION Google Pay credentials are configured (no TEST mode fallback).',
  },
  {
    method: 'GET',
    path: '/api/v1/onramp-providers/no-application',
    auth: 'Public',
    description:
      'Returns self-owned Mainnet package modules (@solramp/sdk/server MainnetOnrampEngine, Google Pay ECv2, FreeP2POnrampEngine, @solana/pay) and the 4-step build blueprint.',
  },
  {
    method: 'GET',
    path: '/api/v1/github-packages/lookup?rail=all&live=true',
    auth: 'Public',
    description:
      'Looks up verified open-source GitHub SDKs and APIs across all accepted payment services (Google Pay, Apple Pay, Cards, ACH/FedNow, SEPA, Wire, P2P, @solana/pay) excluding website and company onramp packages.',
  },
  {
    method: 'POST',
    path: '/api/v1/orders',
    auth: 'Public',
    description:
      'Creates a zero-fee purchase order with locked rate and direct payment rail instructions.',
  },
  {
    method: 'GET',
    path: '/api/v1/orders/lookup?referenceCode=SR-...',
    auth: 'API Key (Optional)',
    description:
      'Looks up purchase orders and settlement signatures by orderId, referenceCode, or destinationWallet using X-SolRamp-Api-Key.',
  },
  {
    method: 'POST',
    path: '/api/v1/google-pay/direct/pay',
    auth: 'Public (PRODUCTION ECv2)',
    description:
      'Dedicated Google Pay Direct Payment API: creates or authorizes an order, decrypts ECv2 tokens in Node.js (P-256 + HKDF + AES-256-CTR), and settles SOL on-chain when verified & funded.',
  },
  {
    method: 'POST',
    path: '/api/v1/google-pay/direct/verify-token',
    auth: 'Public',
    description:
      'Validates a Google Pay PRODUCTION ECv2 token envelope and executes real Node.js ECIES decryption without mutating orders.',
  },
  {
    method: 'POST',
    path: '/api/v1/payments/direct',
    auth: 'Public / Operator Bearer',
    description:
      'Unified direct multi-rail payment endpoint creating and authorizing orders across all 9 accepted payment services (Google Pay, Apple Pay, Cards, Direct Debit, FedNow/ACH, SEPA, Wire, P2P).',
  },
  {
    method: 'POST',
    path: '/api/v1/processors/google-pay/authorize',
    auth: 'Public',
    description:
      'Accepts Google Pay PaymentData tokenization payload, records card network & SHA-256 token digest, and readies order for settlement.',
  },
  {
    method: 'POST',
    path: '/api/v1/processors/pos-card/authorize',
    auth: 'Public',
    description:
      'Records tokenized POS approval (card brand, last4 suffix, approval code) for Credit Card, Prepaid Card, Direct Debit, or Apple Pay POS orders.',
  },
  {
    method: 'POST',
    path: '/api/v1/orders/:id/confirm-payment',
    auth: 'Public',
    description:
      'Submits the buyer payment trace or bank receipt reference for operator/webhook verification.',
  },
  {
    method: 'POST',
    path: '/api/v1/operator/treasury/generate-keypair',
    auth: 'Operator Bearer',
    description:
      'Generates a Solana treasury secret keypair via @solramp/sdk and returns SOLANA_TREASURY_SECRET_KEY once for server secrets.',
  },
  {
    method: 'POST',
    path: '/api/v1/orders/:id/settle',
    auth: 'Operator Bearer',
    description:
      'Signs and broadcasts a real Solana SystemProgram.transfer transaction from treasury to destinationWallet.',
  },
  {
    method: 'POST',
    path: '/api/v1/webhooks/payment',
    auth: 'HMAC-SHA256 + Replay + Idempotency',
    description:
      'Confirmation pay POST verified with X-SolRamp-Signature (t=<unix>,v1=<hmac>) and X-Idempotency-Key that triggers real on-chain SOL delivery.',
  },
  {
    method: 'GET / POST',
    path: '/api/v1/p2p/offers & /api/v1/p2p/orders',
    auth: 'Public (Release: Verified Tx or Operator)',
    description:
      'Self-hosted non-custodial P2P onramp routes for FreeP2POnrampEngine (Zelle, Revolut, SEPA Instant, Cash App, Wire, Cash).',
  },
  {
    method: 'POST',
    path: '/api/v1/operator/google-pay/generate-ecv2-key',
    auth: 'Operator Bearer',
    description:
      'Generates a real NIST P-256 (prime256v1) ECv2 public/private keypair for Google Pay PRODUCTION DIRECT tokenization.',
  },
];

export const ApiLedgerView: React.FC<ApiLedgerViewProps> = ({
  orders,
  onSelectOrder,
  onCreateNewOrder,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (!q) return true;
      return (
        order.referenceCode.toLowerCase().includes(q) ||
        order.destinationWallet.toLowerCase().includes(q) ||
        order.id.toLowerCase().includes(q) ||
        (order.txSignature?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [orders, searchQuery, statusFilter]);

  return (
    <div className="space-y-6">
      {/* Order & Settlement Ledger */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Onramp Order &amp; Settlement Ledger
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Every purchase order and its verified Solana blockchain signature
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search wallet, ref, tx..."
                className="h-9 pl-9 pr-3 rounded-lg border border-slate-300 text-xs text-slate-900 w-56 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'awaiting_payment', label: 'Awaiting' },
                  { id: 'payment_submitted', label: 'Ready' },
                  { id: 'settled', label: 'Settled' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">
              {orders.length === 0
                ? 'No onramp orders recorded yet'
                : 'No matching orders found'}
            </p>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              Create your first zero-fee Solana purchase order to inspect payment instructions and broadcast a real on-chain SOL transfer.
            </p>
            {orders.length === 0 && (
              <button
                type="button"
                onClick={onCreateNewOrder}
                className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium transition-colors"
              >
                Create First Purchase Order
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-3 px-6 font-medium">Reference</th>
                  <th className="py-3 px-4 font-medium">Wallet</th>
                  <th className="py-3 px-4 font-medium">Rail</th>
                  <th className="py-3 px-4 font-medium text-right">Amount</th>
                  <th className="py-3 px-4 font-medium text-right">SOL Delivered</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-6 font-medium text-right">Blockchain Proof</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredOrders.map((order) => (
                  <tr
                    key={order.id}
                    className="hover:bg-slate-50 transition-colors"
                  >
                    <td className="py-3.5 px-6 font-mono text-slate-900 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectOrder(order)}
                        className="hover:text-teal-700 underline-offset-2 hover:underline"
                      >
                        {order.referenceCode}
                      </button>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {order.destinationWallet.slice(0, 6)}...
                      {order.destinationWallet.slice(-6)}
                    </td>
                    <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                      {order.paymentInstructions.railName}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-900 text-right whitespace-nowrap">
                      {order.fiatAmount.toFixed(2)} {order.fiatCurrency}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums font-semibold text-slate-900 text-right whitespace-nowrap">
                      {order.solAmount.toFixed(6)} SOL
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <OrderStatusText status={order.status} />
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      {order.explorerUrl && order.txSignature ? (
                        <a
                          href={order.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-teal-700 hover:text-teal-800 inline-flex items-center gap-1"
                        >
                          {order.txSignature.slice(0, 8)}...
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSelectOrder(order)}
                          className="text-slate-600 hover:text-slate-900 font-medium"
                        >
                          View Order
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* REST API Reference */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex items-center gap-2.5">
          <Server className="w-4 h-4 text-teal-700" />
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Self-Hosted Onramp REST API
            </h3>
            <p className="text-sm text-slate-600 mt-0.5">
              Direct HTTP endpoints served by this application for wallets, mobile apps, and checkout flows
            </p>
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {API_ENDPOINTS.map((ep) => (
            <div
              key={`${ep.method}-${ep.path}`}
              className="px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs">
                  <span className="font-semibold text-teal-700">{ep.method}</span>
                  <span className="text-slate-900 font-medium">{ep.path}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500">{ep.auth}</span>
                </div>
                <p className="text-xs text-slate-600">{ep.description}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
