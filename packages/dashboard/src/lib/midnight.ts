'use client';

/**
 * 1AM wallet integration (window.midnight['1am']).
 *
 * The 1AM wallet handles ZK proving and dust fee sponsorship — users pay zero
 * gas. This module covers detection, connection, and the extension API surface
 * (addresses, balances, signData). When the Compact contract is compiled and
 * its ZK assets hosted, extend the session with the midnight-js providers
 * (FetchZkConfigProvider + getProvingProvider) to prove and submit real
 * transactions; until then claims are relayed via the zk-contracts service.
 */

/** Standard networks plus whatever custom id the wallet reports (e.g. a local
 *  devnet named "undeployed"). */
export type MidnightNetwork = 'preview' | 'preprod' | 'mainnet' | (string & {});
export type WalletKind = '1am' | 'lace';

export interface WalletConfiguration {
  networkId: string;
  indexerUri: string;
  indexerWsUri: string;
  proverServerUri?: string;
  substrateNodeUri?: string;
}

export interface ConnectedSession {
  api: ConnectedWalletApi;
  walletType: WalletKind;
  config: WalletConfiguration;
  unshieldedAddress: string;
}

export interface ConnectedWalletApi {
  getConfiguration?(): Promise<WalletConfiguration>;
  getUnshieldedAddress?(): Promise<{ unshieldedAddress: string }>;
  getShieldedAddresses?(): Promise<{
    shieldedAddress: string;
    shieldedCoinPublicKey: string;
    shieldedEncryptionPublicKey: string;
  }>;
  /** Lace DApp-connector shape. */
  state?(): Promise<{ address?: string; coinPublicKey?: string }>;
  getUnshieldedBalances?(): Promise<Record<string, bigint>>;
  signData?(data: string, options?: { encoding: string }): Promise<string>;
  balanceUnsealedTransaction?(txHex: string): Promise<{ tx: string }>;
  submitTransaction?(txHex: string): Promise<string | void>;
}

interface InjectedWallet {
  /** 1AM entry point. */
  connect?(networkId: MidnightNetwork): Promise<ConnectedWalletApi>;
  /** Lace entry point. */
  enable?(): Promise<ConnectedWalletApi>;
  name?: string;
  apiVersion?: string;
}

declare global {
  interface Window {
    midnight?: { ['1am']?: InjectedWallet; mnLace?: InjectedWallet };
  }
}

/** The extension injects asynchronously — poll, never assume it's present. */
export function detectWallet(
  timeoutMs = 5000
): Promise<{ wallet: InjectedWallet; type: WalletKind } | null> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const check = () => {
      const w1am = window.midnight?.['1am'];
      if (w1am) return resolve({ wallet: w1am, type: '1am' });
      const wLace = window.midnight?.mnLace;
      if (wLace) return resolve({ wallet: wLace, type: 'lace' });
      if (Date.now() - startedAt >= timeoutMs) return resolve(null);
      setTimeout(check, 100);
    };
    check();
  });
}

const NETWORK_FALLBACK_ORDER: MidnightNetwork[] = ['preprod', 'preview', 'mainnet'];

/** 1AM's mismatch error names the wallet's actual network:
 *  "Network mismatch. Wallet is on undeployed, requested mainnet." */
function networkFromMismatchError(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const match = err.message.match(/wallet is on ([a-z0-9_-]+)/i);
  return match ? match[1] : null;
}

async function openWalletApi(
  wallet: InjectedWallet,
  type: WalletKind,
  preferred: MidnightNetwork
): Promise<ConnectedWalletApi> {
  if (type === 'lace' || (!wallet.connect && wallet.enable)) {
    return wallet.enable!();
  }
  // 1AM: the wallet may be configured for a different network than the dApp's
  // preference — follow the wallet rather than fighting it.
  const order = [preferred, ...NETWORK_FALLBACK_ORDER.filter((n) => n !== preferred)];
  let lastError: unknown = null;
  const tried = new Set<string>();
  for (let i = 0; i < order.length; i++) {
    const network = order[i];
    if (tried.has(network)) continue;
    tried.add(network);
    try {
      return await wallet.connect!(network);
    } catch (err) {
      lastError = err;
      // A user rejection should not trigger retries on other networks.
      if (err instanceof Error && /reject|declin|denied/i.test(err.message)) throw err;
      // If the wallet told us which network it is on, try exactly that next.
      const actual = networkFromMismatchError(err);
      if (actual && !tried.has(actual)) order.splice(i + 1, 0, actual);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Wallet refused every known network');
}

async function resolveAddress(api: ConnectedWalletApi): Promise<string> {
  const attempts: Array<() => Promise<string | undefined>> = [
    async () => (await api.getUnshieldedAddress?.())?.unshieldedAddress,
    async () => (await api.getShieldedAddresses?.())?.shieldedAddress,
    async () => (await api.state?.())?.address,
  ];
  for (const attempt of attempts) {
    try {
      const address = await attempt();
      if (address) return address;
    } catch {
      /* try the next shape */
    }
  }
  throw new Error('Connected, but the wallet exposed no address');
}

export async function createConnectedSession(
  wallet: InjectedWallet,
  type: WalletKind,
  network: MidnightNetwork = 'preprod'
): Promise<ConnectedSession> {
  const api = await openWalletApi(wallet, type, network);
  const [config, unshieldedAddress] = await Promise.all([
    api.getConfiguration?.().catch(() => null) ?? Promise.resolve(null),
    resolveAddress(api),
  ]);
  return {
    api,
    walletType: type,
    config: config ?? {
      networkId: network,
      indexerUri: '',
      indexerWsUri: '',
    },
    unshieldedAddress,
  };
}

/** Hex helpers — padStart is mandatory; single-digit bytes corrupt payloads. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex: string): Uint8Array {
  const normalized = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (normalized.length % 2 !== 0) throw new Error('Invalid hex string from wallet.');
  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < normalized.length; i += 2) {
    bytes[i / 2] = parseInt(normalized.slice(i, i + 2), 16);
  }
  return bytes;
}
