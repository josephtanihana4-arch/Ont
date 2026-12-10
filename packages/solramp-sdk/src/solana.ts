import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  clusterApiUrl,
} from '@solana/web3.js';
import { encodeURL } from '@solana/pay';
import bs58 from 'bs58';
import type {
  GeneratedTreasuryKeypair,
  OnChainSignatureSummary,
  SolanaCluster,
} from './types';

export function resolveRpcEndpoint(
  cluster: SolanaCluster = 'mainnet-beta',
  customRpcUrl?: string
): string {
  if (customRpcUrl && customRpcUrl.trim().length > 0) {
    return customRpcUrl.trim();
  }
  return clusterApiUrl(cluster);
}

export function createSolanaConnection(
  cluster: SolanaCluster = 'mainnet-beta',
  customRpcUrl?: string
): Connection {
  return new Connection(resolveRpcEndpoint(cluster, customRpcUrl), 'confirmed');
}

export function validateSolanaAddress(address: string): {
  valid: boolean;
  isOnCurve: boolean;
  publicKey: PublicKey | null;
} {
  try {
    const trimmed = address.trim();
    if (!trimmed) {
      return { valid: false, isOnCurve: false, publicKey: null };
    }
    const pubkey = new PublicKey(trimmed);
    const isOnCurve = PublicKey.isOnCurve(pubkey.toBytes());
    return { valid: true, isOnCurve, publicKey: pubkey };
  } catch {
    return { valid: false, isOnCurve: false, publicKey: null };
  }
}

export async function generateSolanaTreasuryKeypair(): Promise<GeneratedTreasuryKeypair> {
  const keypair = await Keypair.generate();
  return {
    publicKey: keypair.publicKey.toBase58(),
    secretKeyBase58: bs58.encode(keypair.secretKey),
    secretKeyArray: Array.from(keypair.secretKey),
  };
}

export function createSolanaPayUrl(params: {
  recipient: string;
  amountSol?: number;
  label?: string;
  message?: string;
  memo?: string;
}): string {
  const pubkey = new PublicKey(params.recipient.trim());
  const url = encodeURL({
    recipient: pubkey.toBase58(),
    ...(typeof params.amountSol === 'number' && params.amountSol > 0
      ? { amount: Number(params.amountSol.toFixed(6)) }
      : {}),
    ...(params.label ? { label: params.label } : {}),
    ...(params.message ? { message: params.message } : {}),
    ...(params.memo ? { memo: params.memo } : {}),
  });
  return url.toString();
}

export function buildExplorerUrl(
  signature: string,
  cluster: SolanaCluster = 'mainnet-beta'
): string {
  const base = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}`;
  return cluster === 'mainnet-beta' ? base : `${base}?cluster=${cluster}`;
}

export function buildAddressExplorerUrl(
  address: string,
  cluster: SolanaCluster = 'mainnet-beta'
): string {
  const base = `https://explorer.solana.com/address/${encodeURIComponent(address)}`;
  return cluster === 'mainnet-beta' ? base : `${base}?cluster=${cluster}`;
}

export async function getWalletBalance(
  connection: Connection,
  address: string
): Promise<{ sol: number; lamports: number }> {
  const pubkey = new PublicKey(address.trim());
  const rawLamports = await connection.getBalance(pubkey, 'confirmed');
  const lamports = Number(rawLamports);
  return {
    lamports,
    sol: lamports / LAMPORTS_PER_SOL,
  };
}

export async function getRecentWalletTransactions(
  connection: Connection,
  address: string,
  cluster: SolanaCluster = 'mainnet-beta',
  limit = 10
): Promise<OnChainSignatureSummary[]> {
  const pubkey = new PublicKey(address.trim());
  const signatures = await connection.getSignaturesForAddress(pubkey, { limit });
  return signatures.map((item) => ({
    signature: item.signature,
    slot: Number(item.slot),
    blockTime:
      item.blockTime !== null && item.blockTime !== undefined
        ? Number(item.blockTime)
        : null,
    err: item.err !== null,
    confirmationStatus: item.confirmationStatus ?? null,
    explorerUrl: buildExplorerUrl(item.signature, cluster),
  }));
}
