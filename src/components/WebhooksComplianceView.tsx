import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Smartphone,
  Webhook,
} from 'lucide-react';
import type {
  GooglePayProcessorConfig,
  OnrampOrder,
  WebhookEventRecord,
} from '@/packages/solramp-sdk/src/index';
import { solramp } from '@/src/lib/sdkInstance';

interface WebhooksComplianceViewProps {
  orders: OnrampOrder[];
  operatorToken: string | null;
  onOperatorAuthenticated: (token: string) => void;
  onOrderUpdated: (order: OnrampOrder) => void;
  onRefreshAll: () => Promise<void>;
}

interface SecretsStatusResponse {
  webhookConfigured: boolean;
  webhookSource: 'env_secret' | 'generated' | 'unconfigured';
  webhookHint: string | null;
  apiKeyConfigured: boolean;
  apiKeySource: 'env_secret' | 'generated' | 'unconfigured';
  apiKeyHint: string | null;
  googlePay: GooglePayProcessorConfig;
}

const HMAC_POST_EXAMPLE = `import crypto from 'node:crypto';

const payload = JSON.stringify({
  eventId: 'evt_98a1c2',
  eventType: 'payment.confirmed',
  orderId: 'ord_...',
  referenceCode: 'SR-123456',
  settledAmount: 100.00,
  fiatCurrency: 'USD',
  paymentTraceId: 'FEDNOW-99102'
});

const timestamp = Math.floor(Date.now() / 1000);
const hmac = crypto
  .createHmac('sha256', process.env.ONRAMP_WEBHOOK_SECRET)
  .update(\`\${timestamp}.\${payload}\`)
  .digest('hex');

await fetch('https://your-domain/api/v1/webhooks/payment', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-SolRamp-Signature': \`t=\${timestamp},v1=\${hmac}\`,
    'X-Idempotency-Key': 'evt_98a1c2'
  },
  body: payload
});`;

const PRODUCTION_REQUIREMENTS = [
  {
    title: '01. Webhook Security, Replay Window & Idempotency',
    summary:
      'Confirmation Pay POSTs must be signed with HMAC-SHA256 over `${timestamp}.${rawBody}` (`X-SolRamp-Signature`), enforce a ±300s timestamp window against replay attacks, and deduplicate via `X-Idempotency-Key` so retries never double-send SOL.',
  },
  {
    title: '02. Google Pay DIRECT (ECv2) & PCI-DSS Level 1',
    summary:
      'Using Google Pay `DIRECT` tokenization sends an ECIES (NIST P-256 + HKDF-HMAC-SHA256) encrypted card/cryptogram payload directly to your server. Your backend must verify Google root/intermediate signing keys, decrypt the payload, hold PCI-DSS Level 1 certification, and submit to an acquiring card processor.',
  },
  {
    title: '03. KYC Identity Verification (Tiered Onboarding)',
    summary:
      'Regulators classify fiat-to-crypto onramps as VASPs / MSBs. Production deployments require an Identity Verification (IDV) step—collecting government ID + biometric liveness via an IDV API—and storing only an anonymized verification status rather than raw PII in order tables.',
  },
  {
    title: '04. AML Sanctions Screening & On-Chain KYT',
    summary:
      'Screen buyer identities against OFAC, EU, UN, and PEP watchlists, and evaluate every destination Solana address through a KYT blockchain analytics feed before releasing SOL from treasury to block sanctioned or mixer-linked wallets.',
  },
  {
    title: '05. FATF Travel Rule & Chargeback Defense',
    summary:
      'Transfers exceeding regulatory thresholds (e.g., €1,000 EU TFR) require Travel Rule data exchange or cryptographic ownership proof (signed message) for unhosted wallets. Favor instant irreversible bank rails (FedNow, SEPA Instant) and 3DS2 cryptograms because Solana transfers cannot be reversed.',
  },
];

export const WebhooksComplianceView: React.FC<WebhooksComplianceViewProps> = ({
  orders,
  operatorToken,
  onOperatorAuthenticated,
  onOrderUpdated,
  onRefreshAll,
}) => {
  const [authStatus, setAuthStatus] = useState<{ requiresSetup: boolean } | null>(
    null
  );
  const [passcode, setPasscode] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [secretsStatus, setSecretsStatus] = useState<SecretsStatusResponse | null>(
    null
  );
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(
    null
  );
  const [revealedApiKey, setRevealedApiKey] = useState<string | null>(null);
  const [generatedEcV2Key, setGeneratedEcV2Key] = useState<{
    publicKeyBase64: string;
    privateKeyPem: string;
    fingerprint: string;
    activatedOnServer: boolean;
    envOverrideActive: boolean;
  } | null>(null);
  const [generatingEcKey, setGeneratingEcKey] = useState(false);
  const [secretActionError, setSecretActionError] = useState<string | null>(null);

  const [events, setEvents] = useState<WebhookEventRecord[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [customIdempotencyKey, setCustomIdempotencyKey] = useState<string>('');
  const [dispatching, setDispatching] = useState(false);
  const [dispatchResult, setDispatchResult] = useState<string | null>(null);

  const [lookupRef, setLookupRef] = useState('');
  const [lookupApiKey, setLookupApiKey] = useState('');
  const [lookupResult, setLookupResult] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  const [copiedTag, setCopiedTag] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/v1/operator/auth-status')
      .then((r) => r.json())
      .then((d: { requiresSetup: boolean }) => setAuthStatus(d))
      .catch(() => null);
  }, [operatorToken]);

  const loadOperatorWebhookData = useCallback(async () => {
    if (!operatorToken) return;
    try {
      const [secRes, evRes] = await Promise.all([
        fetch('/api/v1/operator/secrets/status', {
          headers: { Authorization: `Bearer ${operatorToken}` },
        }),
        fetch('/api/v1/operator/webhooks/events', {
          headers: { Authorization: `Bearer ${operatorToken}` },
        }),
      ]);
      if (secRes.ok) {
        setSecretsStatus((await secRes.json()) as SecretsStatusResponse);
      }
      if (evRes.ok) {
        const evData = (await evRes.json()) as { events: WebhookEventRecord[] };
        setEvents(evData.events);
      }
    } catch {
      // Ignore transient errors
    }
  }, [operatorToken]);

  useEffect(() => {
    loadOperatorWebhookData();
  }, [loadOperatorWebhookData]);

  useEffect(() => {
    if (!selectedOrderId && orders.length > 0) {
      const pending = orders.find((o) => o.status !== 'settled') ?? orders[0];
      setSelectedOrderId(pending.id);
    }
  }, [orders, selectedOrderId]);

  const handleCopy = (tag: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedTag(tag);
    setTimeout(() => setCopiedTag(null), 1500);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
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
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Authentication failed.');
      }
      setPasscode('');
      onOperatorAuthenticated(data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRotateWebhookSecret = async () => {
    if (!operatorToken) return;
    setSecretActionError(null);
    try {
      const res = await fetch('/api/v1/operator/secrets/rotate-webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as {
        webhookSecret?: string;
        error?: string;
      };
      if (!res.ok || !data.webhookSecret) {
        throw new Error(data.error || 'Failed to rotate webhook secret.');
      }
      setRevealedWebhookSecret(data.webhookSecret);
      await loadOperatorWebhookData();
    } catch (err) {
      setSecretActionError(
        err instanceof Error ? err.message : 'Failed to rotate webhook secret.'
      );
    }
  };

  const handleRotateApiKey = async () => {
    if (!operatorToken) return;
    setSecretActionError(null);
    try {
      const res = await fetch('/api/v1/operator/secrets/rotate-api-key', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as { apiKey?: string; error?: string };
      if (!res.ok || !data.apiKey) {
        throw new Error(data.error || 'Failed to rotate API key.');
      }
      setRevealedApiKey(data.apiKey);
      setLookupApiKey(data.apiKey);
      await loadOperatorWebhookData();
    } catch (err) {
      setSecretActionError(
        err instanceof Error ? err.message : 'Failed to rotate API key.'
      );
    }
  };

  const handleGenerateGooglePayEcKey = async () => {
    if (!operatorToken) return;
    setSecretActionError(null);
    setGeneratingEcKey(true);
    try {
      const res = await fetch('/api/v1/operator/google-pay/generate-ecv2-key', {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
      });
      const data = (await res.json()) as {
        publicKeyBase64?: string;
        privateKeyPem?: string;
        fingerprint?: string;
        activatedOnServer?: boolean;
        envOverrideActive?: boolean;
        error?: string;
      };
      if (!res.ok || !data.publicKeyBase64 || !data.privateKeyPem) {
        throw new Error(data.error || 'Failed to generate Google Pay ECv2 keypair.');
      }
      setGeneratedEcV2Key({
        publicKeyBase64: data.publicKeyBase64,
        privateKeyPem: data.privateKeyPem,
        fingerprint: data.fingerprint || '',
        activatedOnServer: Boolean(data.activatedOnServer),
        envOverrideActive: Boolean(data.envOverrideActive),
      });
      await loadOperatorWebhookData();
    } catch (err) {
      setSecretActionError(
        err instanceof Error ? err.message : 'Failed to generate ECv2 keypair.'
      );
    } finally {
      setGeneratingEcKey(false);
    }
  };

  const handleDispatchSignedWebhook = async () => {
    if (!operatorToken || !selectedOrderId) return;
    setDispatching(true);
    setDispatchResult(null);
    try {
      const res = await fetch('/api/v1/operator/webhooks/dispatch-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${operatorToken}`,
        },
        body: JSON.stringify({
          orderId: selectedOrderId,
          idempotencyKey: customIdempotencyKey.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        order?: OnrampOrder;
        error?: string;
      };
      setDispatchResult(JSON.stringify(data, null, 2));
      if (data.order) {
        onOrderUpdated(data.order);
      }
      await Promise.all([loadOperatorWebhookData(), onRefreshAll()]);
    } catch (err) {
      setDispatchResult(
        JSON.stringify(
          { error: err instanceof Error ? err.message : 'Dispatch failed' },
          null,
          2
        )
      );
    } finally {
      setDispatching(false);
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupRef.trim()) return;
    setLookupLoading(true);
    try {
      const val = lookupRef.trim();
      const query = val.startsWith('ord_')
        ? { orderId: val, apiKey: lookupApiKey.trim() || undefined }
        : val.startsWith('SR-')
          ? { referenceCode: val, apiKey: lookupApiKey.trim() || undefined }
          : { destinationWallet: val, apiKey: lookupApiKey.trim() || undefined };
      const results = await solramp.lookupOrders(query);
      setLookupResult(JSON.stringify({ count: results.length, orders: results }, null, 2));
    } catch (err) {
      setLookupResult(
        JSON.stringify(
          { error: err instanceof Error ? err.message : 'Lookup failed' },
          null,
          2
        )
      );
    } finally {
      setLookupLoading(false);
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
                ? 'Claim Operator Access for Webhooks & Secrets'
                : 'Operator Sign-In'}
            </h2>
            <p className="text-sm text-slate-600 mt-1 leading-relaxed">
              Manage your HMAC webhook signing secret (`whsec_...`), partner API key
              (`sr_live_...`), confirmation POST tester, and Google Pay processor settings.
            </p>
          </div>
        </div>

        <form onSubmit={handleAuthSubmit} className="space-y-4">
          <input
            type="password"
            required
            minLength={8}
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder="Operator passcode (min 8 characters)"
            className="w-full h-11 px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
          />
          {authError && (
            <p className="text-xs text-red-600 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {authError}
            </p>
          )}
          <button
            type="submit"
            disabled={authLoading}
            className="w-full h-11 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors"
          >
            {authLoading
              ? 'Verifying...'
              : authStatus?.requiresSetup
                ? 'Claim Operator Access'
                : 'Unlock Webhooks & Secrets'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* API Keys & Webhook Signing Secrets */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              API Keys &amp; Webhook Signing Secrets
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              HMAC-SHA256 confirmation pay secret and partner lookup key
            </p>
          </div>
          <button
            type="button"
            onClick={loadOperatorWebhookData}
            className="h-9 px-3 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Status
          </button>
        </div>

        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Webhook Secret Card */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Webhook className="w-4 h-4 text-teal-700" />
                Webhook Signing Secret
              </span>
              <span className="text-xs font-mono text-slate-500">
                {secretsStatus?.webhookSource || 'unconfigured'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Signs `POST /api/v1/webhooks/payment` payloads via `X-SolRamp-Signature: t=&lt;unix&gt;,v1=&lt;hmac&gt;`.
            </p>
            <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
              <span className="font-mono text-xs text-slate-800">
                {secretsStatus?.webhookConfigured
                  ? secretsStatus.webhookHint
                  : 'Not configured'}
              </span>
              {secretsStatus?.webhookSource !== 'env_secret' && (
                <button
                  type="button"
                  onClick={handleRotateWebhookSecret}
                  className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium whitespace-nowrap"
                >
                  {secretsStatus?.webhookConfigured ? 'Rotate Secret' : 'Generate Secret'}
                </button>
              )}
            </div>
            {revealedWebhookSecret && (
              <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 space-y-1.5">
                <p className="text-xs font-medium text-teal-900">
                  Copy your webhook signing secret now (shown once):
                </p>
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono text-teal-950 break-all">
                    {revealedWebhookSecret}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopy('whsec', revealedWebhookSecret)}
                    className="text-xs font-medium text-teal-800 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedTag === 'whsec' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Copy
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Partner API Key Card */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-teal-700" />
                Partner Lookup API Key
              </span>
              <span className="text-xs font-mono text-slate-500">
                {secretsStatus?.apiKeySource || 'unconfigured'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Protects `GET /api/v1/orders/lookup` via `X-SolRamp-Api-Key` header. Stored as SHA-256 hash on server.
            </p>
            <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
              <span className="font-mono text-xs text-slate-800">
                {secretsStatus?.apiKeyConfigured
                  ? secretsStatus.apiKeyHint
                  : 'Not configured (open lookup)'}
              </span>
              {secretsStatus?.apiKeySource !== 'env_secret' && (
                <button
                  type="button"
                  onClick={handleRotateApiKey}
                  className="h-8 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium whitespace-nowrap"
                >
                  {secretsStatus?.apiKeyConfigured ? 'Rotate Key' : 'Generate API Key'}
                </button>
              )}
            </div>
            {revealedApiKey && (
              <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 space-y-1.5">
                <p className="text-xs font-medium text-teal-900">
                  Copy your Partner API Key now (shown once):
                </p>
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono text-teal-950 break-all">
                    {revealedApiKey}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopy('apikey', revealedApiKey)}
                    className="text-xs font-medium text-teal-800 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedTag === 'apikey' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Copy
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {secretActionError && (
          <div className="mx-6 mb-6 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {secretActionError}
          </div>
        )}
      </div>

      {/* Google Pay Production API & ECv2 Cryptographic Key (No TEST / No Simulation) */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-teal-700" />
              Google Pay Production API &amp; ECv2 Key (No Test / No Simulation)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Strictly enforces <code className="font-mono">environment: &apos;PRODUCTION&apos;</code> via{' '}
              <code className="font-mono">pay.google.com/gp/p/js/pay.js</code> — TEST environment and simulated tokens are rejected.
            </p>
          </div>
          <button
            type="button"
            onClick={handleGenerateGooglePayEcKey}
            disabled={generatingEcKey}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            {generatingEcKey ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <KeyRound className="w-3.5 h-3.5" />
            )}
            Generate ECv2 P-256 Keypair
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-slate-500">Processor Environment</span>
              <p className="font-mono font-semibold text-slate-900">
                {secretsStatus?.googlePay.configured
                  ? 'PRODUCTION (Active)'
                  : 'DISABLED (No TEST fallback)'}
              </p>
              <p className="text-slate-500">
                Requires <code className="font-mono">GOOGLE_PAY_ENVIRONMENT=PRODUCTION</code> &amp;{' '}
                <code className="font-mono">GOOGLE_PAY_MERCHANT_ID</code>
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-slate-500">Tokenization &amp; Key Source</span>
              <p className="font-mono font-semibold text-slate-900">
                {secretsStatus?.googlePay.tokenizationType || 'DIRECT'} ·{' '}
                {secretsStatus?.googlePay.directKeySource || 'unconfigured'}
              </p>
              <p className="text-slate-500 font-mono truncate">
                {secretsStatus?.googlePay.directPublicKey
                  ? `ECv2 Pub: ${secretsStatus.googlePay.directPublicKey.slice(0, 18)}...`
                  : 'Generate ECv2 P-256 keypair or set Gateway'}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-slate-500">ECv2 Decryption Private Key</span>
              <p className="font-mono font-semibold text-slate-900">
                {secretsStatus?.googlePay.directPrivateKeyConfigured
                  ? 'Configured (Server-Only)'
                  : 'Unset'}
              </p>
              <p className="text-slate-500">
                Set <code className="font-mono">GOOGLE_PAY_DIRECT_PRIVATE_KEY</code> in Secrets
              </p>
            </div>
          </div>

          {generatedEcV2Key && (
            <div className="p-4 rounded-lg bg-teal-50 border border-teal-200 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-teal-900">
                  Generated Real NIST P-256 (prime256v1) ECv2 Keypair · Fingerprint {generatedEcV2Key.fingerprint}
                </span>
                <button
                  type="button"
                  onClick={() => setGeneratedEcV2Key(null)}
                  className="text-teal-800 hover:underline font-medium"
                >
                  Dismiss
                </button>
              </div>
              <p className="text-teal-900 leading-relaxed">
                Register the uncompressed 65-byte <code className="font-mono">GOOGLE_PAY_DIRECT_PUBLIC_KEY</code> in Google Pay &amp; Wallet Console (or Payments Merchant API), and store both keys plus <code className="font-mono">GOOGLE_PAY_ENVIRONMENT=PRODUCTION</code> and <code className="font-mono">GOOGLE_PAY_MERCHANT_ID</code> in Secrets.
              </p>
              <div className="space-y-2">
                <div className="p-2.5 rounded-md bg-white border border-teal-200 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">GOOGLE_PAY_DIRECT_PUBLIC_KEY (Base64 ECv2)</div>
                    <code className="font-mono text-slate-900 break-all">
                      {generatedEcV2Key.publicKeyBase64}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('gpaypub', generatedEcV2Key.publicKeyBase64)}
                    className="h-8 px-2.5 rounded-md bg-slate-900 text-white inline-flex items-center gap-1 shrink-0"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedTag === 'gpaypub' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="p-2.5 rounded-md bg-white border border-teal-200 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">GOOGLE_PAY_DIRECT_PRIVATE_KEY (PKCS8 PEM)</div>
                    <code className="font-mono text-slate-900 break-all whitespace-pre-wrap">
                      {generatedEcV2Key.privateKeyPem}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('gpaypriv', generatedEcV2Key.privateKeyPem)}
                    className="h-8 px-2.5 rounded-md bg-slate-900 text-white inline-flex items-center gap-1 shrink-0"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedTag === 'gpaypriv' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Pay POST Runner & Order Lookup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Signed Confirmation Pay POST */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Test Signed Confirmation Pay POST
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Dispatches a real HMAC-SHA256 signed payload to `POST /api/v1/webhooks/payment` with replay protection &amp; idempotency.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Target Purchase Order
              </label>
              <select
                value={selectedOrderId}
                onChange={(e) => setSelectedOrderId(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono bg-white"
              >
                {orders.length === 0 ? (
                  <option value="">No orders created yet</option>
                ) : (
                  orders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.referenceCode} · {o.solAmount.toFixed(4)} SOL ({o.status})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                X-Idempotency-Key (optional — reuse same key to test replay deduplication)
              </label>
              <input
                type="text"
                value={customIdempotencyKey}
                onChange={(e) => setCustomIdempotencyKey(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
              />
            </div>

            <button
              type="button"
              onClick={handleDispatchSignedWebhook}
              disabled={
                dispatching || !selectedOrderId || !secretsStatus?.webhookConfigured
              }
              className="w-full h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium inline-flex items-center justify-center gap-2"
            >
              {dispatching ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Signing &amp; Settling...
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  Send Signed Confirmation POST
                </>
              )}
            </button>
          </div>

          {dispatchResult && (
            <pre className="h-44 overflow-auto p-3.5 rounded-lg bg-slate-950 text-slate-100 font-mono text-xs">
              {dispatchResult}
            </pre>
          )}
        </div>

        {/* Order Lookup API Tester */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Order &amp; Payment Lookup API
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Query `GET /api/v1/orders/lookup` by `SR-...` reference, `ord_...` ID, or Solana wallet address.
            </p>
          </div>

          <form onSubmit={handleLookup} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reference Code, Order ID, or Wallet Address
              </label>
              <input
                type="text"
                value={lookupRef}
                onChange={(e) => setLookupRef(e.target.value)}
                placeholder="SR-123456 or ord_... or Solana public key"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                X-SolRamp-Api-Key Header (required if Partner API Key is active)
              </label>
              <input
                type="text"
                value={lookupApiKey}
                onChange={(e) => setLookupApiKey(e.target.value)}
                placeholder="sr_live_..."
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-mono"
              />
            </div>

            <button
              type="submit"
              disabled={lookupLoading || !lookupRef.trim()}
              className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-medium inline-flex items-center justify-center gap-2"
            >
              {lookupLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Querying...
                </>
              ) : (
                <>
                  <Search className="w-3.5 h-3.5" />
                  Lookup Order
                </>
              )}
            </button>
          </form>

          {lookupResult && (
            <pre className="h-44 overflow-auto p-3.5 rounded-lg bg-slate-950 text-slate-100 font-mono text-xs">
              {lookupResult}
            </pre>
          )}
        </div>
      </div>

      {/* Webhook Delivery Audit Log */}
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Webhook Delivery &amp; Signature Audit Log
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Every incoming confirmation POST verified against HMAC-SHA256, timestamp window, and idempotency cache
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {events.length} events
          </span>
        </div>

        {events.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-600">
            No webhook confirmation POSTs received yet. Generate a webhook secret above and test a signed confirmation POST.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-3 px-6 font-medium">Event ID</th>
                  <th className="py-3 px-4 font-medium">Order Ref</th>
                  <th className="py-3 px-4 font-medium">HMAC</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Message</th>
                  <th className="py-3 px-6 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50">
                    <td className="py-3 px-6 font-mono text-slate-900 whitespace-nowrap">
                      {ev.id}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {ev.referenceCode || ev.orderId || '—'}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {ev.signatureValid ? (
                        <span className="inline-flex items-center gap-1 text-teal-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Rejected
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-800 whitespace-nowrap">
                      {ev.status}
                    </td>
                    <td className="py-3 px-4 text-slate-600 max-w-md truncate">
                      {ev.message}
                    </td>
                    <td className="py-3 px-6 font-mono tabular-nums text-slate-500 text-right whitespace-nowrap">
                      {new Date(ev.receivedAt).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* HMAC Signing Example & Self-Hosted Onramp Production Blueprint */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Bank / Processor Webhook Signer
            </h3>
            <button
              type="button"
              onClick={() => handleCopy('hmac', HMAC_POST_EXAMPLE)}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
            >
              {copiedTag === 'hmac' ? (
                <Check className="w-3.5 h-3.5 text-teal-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Copy
            </button>
          </div>
          <pre className="p-5 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto">
            {HMAC_POST_EXAMPLE}
          </pre>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">
              What a Self-Hosted Crypto Onramp Requires in Production
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {secretsStatus?.googlePay.configured
                ? 'Google Pay PRODUCTION & regulatory architecture checklist'
                : 'No-Application POS, self-hosted webhooks & regulatory architecture checklist'}
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {PRODUCTION_REQUIREMENTS.map((item) => (
              <div key={item.title} className="px-6 py-4 space-y-1">
                <h4 className="text-sm font-semibold text-slate-900">{item.title}</h4>
                <p className="text-xs text-slate-600 leading-relaxed">{item.summary}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
