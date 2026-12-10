import React, { useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Loader2,
  Play,
  Terminal,
} from 'lucide-react';
import type { FiatCurrency } from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';

type SdkMethodKey =
  | 'getHealth'
  | 'getQuote'
  | 'getPaymentRails'
  | 'listNoApplicationProviders'
  | 'inspectWallet';

const INSTALL_SNIPPET = `import { SolRampClient, validateSolanaAddress } from '@solramp/sdk';

// Initialize directly against your own API & Solana RPC (no Coinbase/Stripe SDKs)
const solramp = new SolRampClient({
  apiBaseUrl: window.location.origin,
  cluster: 'mainnet-beta', // or 'devnet'
});

// 1. Verify recipient address directly with @solana/web3.js
const check = validateSolanaAddress('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');

// 2. Fetch live zero-fee quote (0.00% fee, $0.00 spread)
const quote = await solramp.getQuote({
  fiatAmount: 100,
  fiatCurrency: 'USD',
});

// 3. Create direct multi-rail purchase order
const order = await solramp.createOrder({
  destinationWallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
  fiatAmount: 100,
  fiatCurrency: 'USD',
  paymentRail: 'bank_ach',
});`;

const BLOCKCHAIN_CONNECTOR_SNIPPET = `import {
  generateSolanaTreasuryKeypair,
  createSolanaPayUrl,
} from '@solramp/sdk';
import {
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';

// Generate a Solana treasury secret keypair in package (or run: npm run keygen)
const { publicKey, secretKeyBase58 } = await generateSolanaTreasuryKeypair();

// Encode a @solana/pay POS QR URI
const solanaPayUri = createSolanaPayUrl({
  recipient: order.destinationWallet,
  amountSol: order.solAmount,
  label: 'SolRamp POS',
  memo: order.referenceCode,
});

// Server-side direct settlement from treasury
const tx = new Transaction().add(
  SystemProgram.transfer({
    fromPubkey: treasuryKeypair.publicKey,
    toPubkey: new PublicKey(order.destinationWallet),
    lamports: order.lamports,
  })
);
const signature = await sendAndConfirmTransaction(solanaConnection, tx, [treasuryKeypair]);`;

export const SdkExplorerView: React.FC = () => {
  const [selectedMethod, setSelectedMethod] = useState<SdkMethodKey>('getQuote');
  const [quoteAmount, setQuoteAmount] = useState<string>('150');
  const [quoteCurrency, setQuoteCurrency] = useState<FiatCurrency>('USD');
  const [walletAddress, setWalletAddress] = useState<string>(
    '11111111111111111111111111111111'
  );
  const [running, setRunning] = useState<boolean>(false);
  const [outputJson, setOutputJson] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const runSdkMethod = async () => {
    setRunning(true);
    try {
      let result: unknown;
      if (selectedMethod === 'getHealth') {
        result = await solramp.getHealth();
      } else if (selectedMethod === 'getPaymentRails') {
        result = await solramp.getPaymentRails();
      } else if (selectedMethod === 'getQuote') {
        result = await solramp.getQuote({
          fiatAmount: Number(quoteAmount) || 100,
          fiatCurrency: quoteCurrency,
        });
      } else if (selectedMethod === 'listNoApplicationProviders') {
        result = await solramp.listNoApplicationProviders({
          wallet: walletAddress,
          amount: Number(quoteAmount) || 100,
          currency: quoteCurrency,
        });
      } else {
        result = await solramp.inspectWallet(walletAddress);
      }
      setOutputJson(JSON.stringify(result, null, 2));
    } catch (err) {
      setOutputJson(
        JSON.stringify(
          { error: err instanceof Error ? err.message : 'SDK call failed' },
          null,
          2
        )
      );
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Interactive SDK Live Sandbox */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              @solramp/sdk Interactive Runner
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Execute live SDK methods against `/api/v1/*` and `@solana/web3.js`
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            packages/solramp-sdk/src/index.ts
          </span>
        </div>

        <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-4">
            <div>
              <span className="block text-xs font-medium text-slate-700 mb-2">
                Select SDK Method
              </span>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { key: 'getQuote', label: 'solramp.getQuote()' },
                    { key: 'listNoApplicationProviders', label: 'solramp.listNoApplicationProviders()' },
                    { key: 'getHealth', label: 'solramp.getHealth()' },
                    { key: 'getPaymentRails', label: 'solramp.getPaymentRails()' },
                    { key: 'inspectWallet', label: 'solramp.inspectWallet()' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setSelectedMethod(item.key)}
                    className={`px-3 py-2.5 rounded-lg border text-left font-mono text-xs transition-colors truncate ${
                      selectedMethod === item.key
                        ? 'border-teal-600 bg-teal-50/50 text-teal-900 font-medium'
                        : 'border-slate-200 text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {selectedMethod === 'getQuote' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    fiatAmount
                  </label>
                  <input
                    type="number"
                    value={quoteAmount}
                    onChange={(e) => setQuoteAmount(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    fiatCurrency
                  </label>
                  <select
                    value={quoteCurrency}
                    onChange={(e) => setQuoteCurrency(e.target.value as FiatCurrency)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                  </select>
                </div>
              </div>
            )}

            {selectedMethod === 'inspectWallet' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  address (Solana Base58 Public Key)
                </label>
                <input
                  type="text"
                  value={walletAddress}
                  onChange={(e) => setWalletAddress(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </div>
            )}

            <button
              type="button"
              onClick={runSdkMethod}
              disabled={running}
              className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Executing SDK Call...
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  Run SDK Call
                </>
              )}
            </button>
          </div>

          <div className="lg:col-span-7">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-slate-500" />
                Live JSON Response
              </span>
              {outputJson && (
                <button
                  type="button"
                  onClick={() => handleCopy('json', outputJson)}
                  className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                >
                  {copiedId === 'json' ? (
                    <Check className="w-3.5 h-3.5 text-teal-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy
                </button>
              )}
            </div>
            <pre className="h-64 overflow-auto p-4 rounded-lg bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed">
              {outputJson ?? 'Click "Run SDK Call" to execute a live request against the Solana onramp engine.'}
            </pre>
          </div>
        </div>
      </div>

      {/* SDK Integration Snippets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-teal-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Client Onramp SDK Usage
              </h3>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('client', INSTALL_SNIPPET)}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
            >
              {copiedId === 'client' ? (
                <Check className="w-3.5 h-3.5 text-teal-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy
            </button>
          </div>
          <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto">
            {INSTALL_SNIPPET}
          </pre>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-teal-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Direct Solana Blockchain Settlement
              </h3>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('chain', BLOCKCHAIN_CONNECTOR_SNIPPET)}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
            >
              {copiedId === 'chain' ? (
                <Check className="w-3.5 h-3.5 text-teal-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy
            </button>
          </div>
          <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto">
            {BLOCKCHAIN_CONNECTOR_SNIPPET}
          </pre>
        </div>
      </div>
    </div>
  );
};
