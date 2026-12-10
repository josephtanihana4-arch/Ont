import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Code2,
  Database,
  GitBranch,
  Landmark,
  Layers,
  RefreshCw,
  Store,
  Webhook,
  CreditCard,
} from 'lucide-react';
import type { OnrampOrder, SolanaNetworkHealth } from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';
import { BuySolView } from '@/src/components/BuySolView';
import { PosTerminalView } from '@/src/components/PosTerminalView';
import { BuildOwnOnrampView } from '@/src/components/BuildOwnOnrampView';
import { P2PGitHubOnrampView } from '@/src/components/P2PGitHubOnrampView';
import { TreasuryView } from '@/src/components/TreasuryView';
import { WebhooksComplianceView } from '@/src/components/WebhooksComplianceView';
import { SdkExplorerView } from '@/src/components/SdkExplorerView';
import { ApiLedgerView } from '@/src/components/ApiLedgerView';
import { ThirdPartyOnrampView } from '@/src/components/ThirdPartyOnrampView';

type ActiveTab =
  | 'buy'
  | 'third_party'
  | 'pos'
  | 'p2p'
  | 'blueprint'
  | 'treasury'
  | 'webhooks'
  | 'sdk'
  | 'api';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'buy',
    label: 'Self-Hosted Onramp',
    breadcrumb: 'Onramp / Self-Hosted Mainnet & Google Pay Production',
    icon: <ArrowLeftRight className="w-4 h-4" />,
  },
  {
    id: 'third_party',
    label: 'Third-Party Onramps',
    breadcrumb: 'Onramp / Installed Third-Party SDKs (Ramp & Onramp.money)',
    icon: <CreditCard className="w-4 h-4" />,
  },
  {
    id: 'pos',
    label: 'Payment POS',
    breadcrumb: 'Onramp / Payment POS (Google Pay, Card, Prepaid, Apple Pay)',
    icon: <Store className="w-4 h-4" />,
  },
  {
    id: 'p2p',
    label: 'Free P2P Onramp',
    breadcrumb: 'Onramp / Self-Hosted FreeP2POnrampEngine',
    icon: <GitBranch className="w-4 h-4" />,
  },
  {
    id: 'blueprint',
    label: 'Company & OSS APIs',
    breadcrumb: 'Lookup / No-Sales-Rep Company APIs, GitHub OSS & Self-Hosted',
    icon: <Layers className="w-4 h-4" />,
  },
  {
    id: 'treasury',
    label: 'Treasury & Settlement',
    breadcrumb: 'Operations / Treasury & Settlement',
    icon: <Landmark className="w-4 h-4" />,
  },
  {
    id: 'webhooks',
    label: 'Webhooks & Secrets',
    breadcrumb: 'Security / Webhooks, API Keys & Blueprint',
    icon: <Webhook className="w-4 h-4" />,
  },
  {
    id: 'sdk',
    label: 'SDK & Package',
    breadcrumb: 'Developer / @solramp/sdk',
    icon: <Code2 className="w-4 h-4" />,
  },
  {
    id: 'api',
    label: 'REST API & Ledger',
    breadcrumb: 'Developer / REST API & Ledger',
    icon: <Database className="w-4 h-4" />,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('buy');
  const [health, setHealth] = useState<SolanaNetworkHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState<boolean>(true);
  const [orders, setOrders] = useState<OnrampOrder[]>([]);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [operatorToken, setOperatorToken] = useState<string | null>(null);

  const refreshHealthAndOrders = useCallback(async () => {
    setHealthLoading(true);
    try {
      const [h, o] = await Promise.all([
        solramp.getHealth(),
        solramp.listOrders(),
      ]);
      setHealth(h);
      setOrders(o);
    } catch {
      // Handled inline
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshHealthAndOrders();
  }, [refreshHealthAndOrders]);

  const handleOrderCreated = useCallback((order: OnrampOrder) => {
    setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
    setActiveOrderId(order.id);
  }, []);

  const handleOrderUpdated = useCallback((updated: OnrampOrder) => {
    setOrders((prev) =>
      prev.some((o) => o.id === updated.id)
        ? prev.map((o) => (o.id === updated.id ? updated : o))
        : [updated, ...prev]
    );
  }, []);

  const activeOrder = orders.find((o) => o.id === activeOrderId) ?? null;
  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab)!;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Workspace Sidebar */}
      <aside className="lg:w-64 lg:shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between">
        <div>
          <div className="h-16 px-6 flex items-center border-b border-slate-200">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              SolRamp
            </span>
          </div>

          <nav
            aria-label="Primary workspace navigation"
            className="p-3 flex lg:flex-col gap-1 overflow-x-auto"
          >
            {NAV_ITEMS.map((item) => {
              const active = item.id === activeTab;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 text-left ${
                    active
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className={active ? 'text-teal-700' : 'text-slate-500'}>
                    {item.icon}
                  </span>
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block p-5 border-t border-slate-200 space-y-2 text-xs text-slate-600">
          <div className="flex items-center justify-between">
            <span>Cluster</span>
            <span className="font-mono text-slate-900">
              {health?.cluster === 'devnet' ? 'devnet' : 'mainnet-beta'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Platform Fee</span>
            <span className="font-mono tabular-nums text-teal-700 font-medium">
              0.00%
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Treasury</span>
            <span className="font-mono tabular-nums text-slate-900">
              {health?.treasuryBalanceSol !== null &&
              health?.treasuryBalanceSol !== undefined
                ? `${health.treasuryBalanceSol.toFixed(3)} SOL`
                : 'Unset'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8">
          <div className="min-w-0 flex items-center gap-3">
            <span className="text-sm font-medium text-slate-900 truncate">
              {currentNav.breadcrumb}
            </span>
            <span className="hidden md:inline text-xs text-slate-400">·</span>
            <span className="hidden md:inline text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap">
              {health?.priceUsd
                ? `SOL $${health.priceUsd.toFixed(2)}`
                : 'Connecting SOL oracle'}
            </span>
            <span className="hidden xl:inline text-xs text-slate-400">·</span>
            <span className="hidden xl:inline text-xs text-slate-600 whitespace-nowrap">
              Direct @solana/web3.js · Google Pay &amp; HMAC Webhooks
            </span>
          </div>

          <button
            type="button"
            onClick={refreshHealthAndOrders}
            disabled={healthLoading}
            className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${healthLoading ? 'animate-spin' : ''}`}
            />
            Refresh Chain
          </button>
        </header>

        {/* Viewport Content */}
        <main className="flex-1 p-6 max-w-6xl w-full mx-auto">
          {activeTab === 'buy' && (
            <BuySolView
              health={health}
              activeOrder={activeOrder}
              operatorToken={operatorToken}
              onOrderCreated={handleOrderCreated}
              onOrderUpdated={handleOrderUpdated}
              onRefreshHealth={refreshHealthAndOrders}
              onNavigateToTreasury={() => setActiveTab('treasury')}
              onNavigateToLookup={() => setActiveTab('blueprint')}
              onNavigateToThirdParty={() => setActiveTab('third_party')}
            />
          )}

          {activeTab === 'third_party' && (
            <ThirdPartyOnrampView
              health={health}
              operatorToken={operatorToken}
              onRefreshHealth={refreshHealthAndOrders}
              onNavigateToSelfHosted={() => setActiveTab('buy')}
            />
          )}

          {activeTab === 'pos' && (
            <PosTerminalView
              health={health}
              activeOrder={activeOrder}
              operatorToken={operatorToken}
              onOrderCreated={handleOrderCreated}
              onOrderUpdated={handleOrderUpdated}
              onRefreshHealth={refreshHealthAndOrders}
              onNavigateToTreasury={() => setActiveTab('treasury')}
            />
          )}

          {activeTab === 'p2p' && (
            <P2PGitHubOnrampView
              health={health}
              operatorToken={operatorToken}
              onRefreshHealth={refreshHealthAndOrders}
            />
          )}

          {activeTab === 'blueprint' && (
            <BuildOwnOnrampView
              health={health}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          )}

          {activeTab === 'treasury' && (
            <TreasuryView
              health={health}
              orders={orders}
              operatorToken={operatorToken}
              onOperatorAuthenticated={setOperatorToken}
              onRefreshHealth={refreshHealthAndOrders}
              onOrderUpdated={handleOrderUpdated}
            />
          )}

          {activeTab === 'webhooks' && (
            <WebhooksComplianceView
              orders={orders}
              operatorToken={operatorToken}
              onOperatorAuthenticated={setOperatorToken}
              onOrderUpdated={handleOrderUpdated}
              onRefreshAll={refreshHealthAndOrders}
            />
          )}

          {activeTab === 'sdk' && <SdkExplorerView />}

          {activeTab === 'api' && (
            <ApiLedgerView
              orders={orders}
              onSelectOrder={(order) => {
                setActiveOrderId(order.id);
                setActiveTab('buy');
              }}
              onCreateNewOrder={() => setActiveTab('buy')}
            />
          )}
        </main>
      </div>
    </div>
  );
}
