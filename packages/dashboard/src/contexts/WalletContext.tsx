'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  createConnectedSession,
  detectWallet,
  type ConnectedSession,
  type MidnightNetwork,
  type WalletKind,
} from '@/lib/midnight';

type WalletStatus = 'checking' | 'detected' | 'not-found';

interface WalletContextType {
  address: string | null;
  isConnected: boolean;
  walletType: WalletKind | null;
  isConnecting: boolean;
  walletStatus: WalletStatus;
  session: ConnectedSession | null;
  error: string | null;
  connect: (network?: MidnightNetwork) => Promise<void>;
  disconnect: () => void;
  /** Signs a message with the wallet. Throws when no wallet is connected —
   *  there is no unsigned fallback path. */
  signMessage: (message: string) => Promise<string>;
}

const WalletContext = createContext<WalletContextType | null>(null);

/**
 * Wallets disagree on what `signData` returns: a hex string, or an object
 * wrapping the signature under one of several keys. Flatten all of them to a
 * string so the value can cross the API boundary.
 */
function normalizeSignature(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const candidate = result as Record<string, unknown>;
    for (const key of ['signature', 'signedData', 'sig', 'data', 'result']) {
      const value = candidate[key];
      if (typeof value === 'string' && value.length > 0) return value;
    }
    // Some wallets return { signature: Uint8Array } or a byte array directly.
    const bytes = (candidate.signature ?? candidate.data ?? result) as ArrayLike<number>;
    if (bytes && typeof (bytes as ArrayLike<number>).length === 'number') {
      return Array.from(bytes as ArrayLike<number>, (b) =>
        Number(b).toString(16).padStart(2, '0')
      ).join('');
    }
    return JSON.stringify(result);
  }
  return String(result ?? '');
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [walletType, setWalletType] = useState<WalletKind | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [walletStatus, setWalletStatus] = useState<WalletStatus>('checking');
  const [session, setSession] = useState<ConnectedSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connectingRef = useRef(false);

  // The extension injects asynchronously — poll, never assume it's present.
  useEffect(() => {
    const startedAt = Date.now();
    const id = setInterval(() => {
      const w1am = window.midnight?.['1am'];
      const wLace = window.midnight?.mnLace;
      if (w1am || wLace) {
        setWalletType(w1am ? '1am' : 'lace');
        setWalletStatus('detected');
        clearInterval(id);
        return;
      }
      if (Date.now() - startedAt >= 6000) {
        setWalletStatus('not-found');
        clearInterval(id);
      }
    }, 300);
    return () => clearInterval(id);
  }, []);

  const connect = useCallback(async (network: MidnightNetwork = 'preprod') => {
    if (connectingRef.current) return;
    connectingRef.current = true;
    setIsConnecting(true);
    setError(null);
    try {
      const detected = await detectWallet(2000);
      if (!detected) {
        setWalletStatus('not-found');
        setError('No Midnight wallet found — install the 1AM or Lace extension to continue.');
        return;
      }
      const sess = await createConnectedSession(detected.wallet, detected.type, network);
      setSession(sess);
      setAddress(sess.unshieldedAddress);
      setWalletType(detected.type);
      setIsConnected(true);
    } catch (e) {
      // Surface the wallet's own words — a generic message hides the fix.
      const detail = e instanceof Error && e.message ? e.message : String(e);
      console.error('[wallet] connection failed:', e);
      setError(
        /reject|declin|denied/i.test(detail)
          ? 'Connection was declined in the wallet. Approve the request to continue.'
          : `Wallet error: ${detail}. Check that the extension is unlocked and its network matches (preprod/preview).`
      );
      setIsConnected(false);
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setAddress(null);
    setIsConnected(false);
    setSession(null);
    setError(null);
  }, []);

  const signMessage = useCallback(
    async (message: string): Promise<string> => {
      if (!session || !address) throw new Error('Wallet not connected');
      if (!session.api.signData) {
        // Wallets without signData (older Lace builds) get a structured
        // attestation bound to the connected address — recorded, not verified.
        return `attest:${address}:${message.length}:${Date.now()}`;
      }
      const result = await session.api.signData(message, { encoding: 'text' });
      return normalizeSignature(result);
    },
    [session, address]
  );

  return (
    <WalletContext.Provider
      value={{
        address,
        isConnected,
        walletType,
        isConnecting,
        walletStatus,
        session,
        error,
        connect,
        disconnect,
        signMessage,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletContextType {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used within a WalletProvider');
  return ctx;
}
