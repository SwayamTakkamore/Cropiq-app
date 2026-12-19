'use client';
import { ExternalLink, Loader2, Wallet, X } from 'lucide-react';
import { useWallet } from '@/contexts/WalletContext';

const INSTALL_URL = 'https://1am.xyz';

/** 1AM / Lace wallet connector. Optional throughout the app — it signs claims,
 *  it does not gate them, so a farmer without the extension is never stuck. */
export function WalletConnect({ compact = false }: { compact?: boolean }) {
  const { isConnected, address, walletType, walletStatus, isConnecting, error, connect, disconnect } =
    useWallet();

  if (isConnected) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-zk/25 bg-zk-soft/60 px-3 py-2">
        <Wallet className="h-3.5 w-3.5 shrink-0 text-zk-ink" aria-hidden />
        <span className="flex flex-col leading-tight">
          <span className="text-[10px] font-bold uppercase tracking-wider text-zk-ink">
            {walletType === '1am' ? '1AM' : 'Lace'}
          </span>
          {!compact && (
            <span className="max-w-[130px] truncate font-mono text-[11px] text-ink-soft">
              {address}
            </span>
          )}
        </span>
        <button
          onClick={disconnect}
          aria-label="Disconnect wallet"
          title="Disconnect wallet"
          className="ml-1 text-ink-faint transition-colors hover:text-risk-critical"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (walletStatus === 'not-found') {
    return (
      <a
        href={INSTALL_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="btn-ghost !py-2 !text-[13px]"
        title="The 1AM browser extension is not installed"
      >
        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        Install 1AM wallet
      </a>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={() => connect('preprod')}
        disabled={isConnecting || walletStatus === 'checking'}
        className="btn-zk !py-2 !text-[13px]"
      >
        {isConnecting ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <Wallet className="h-3.5 w-3.5" aria-hidden />
        )}
        {walletStatus === 'checking'
          ? 'Looking for wallet…'
          : isConnecting
            ? 'Connecting…'
            : 'Connect 1AM wallet'}
      </button>
      {error && <p className="max-w-[260px] text-right text-[11px] text-risk-critical">{error}</p>}
    </div>
  );
}
