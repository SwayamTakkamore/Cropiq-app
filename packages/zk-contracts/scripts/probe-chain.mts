/**
 * Probe: can we actually reach the local Midnight chain and pay for a
 * transaction?
 *
 * Everything downstream — deploying the contract, submitting a claim as a real
 * transaction — depends on holding DUST, and DUST only accrues from NIGHT that
 * has been explicitly registered on-chain. So this answers the one question
 * worth answering before writing any deploy code: does this wallet have funds
 * on this node.
 *
 *   npx tsx scripts/probe-chain.ts [seedHex]
 */

import { WebSocket } from 'ws';
// Must be set before any wallet import: the wallet syncs over GraphQL
// subscriptions, and without a global WebSocket in Node those fail silently
// rather than loudly.
(globalThis as unknown as { WebSocket: unknown }).WebSocket = WebSocket;

import * as Rx from 'rxjs';
import { setNetworkId, getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { HDWallet, Roles } from '@midnight-ntwrk/wallet-sdk-hd';
import * as ledger from '@midnight-ntwrk/ledger-v8';
import { ShieldedWallet } from '@midnight-ntwrk/wallet-sdk-shielded';
import {
  UnshieldedWallet,
  createKeystore,
  PublicKey,
  InMemoryTransactionHistoryStorage,
} from '@midnight-ntwrk/wallet-sdk-unshielded-wallet';
import { DustWallet } from '@midnight-ntwrk/wallet-sdk-dust-wallet';
import { WalletFacade } from '@midnight-ntwrk/wallet-sdk-facade';

const INDEXER = process.env.MN_INDEXER ?? 'http://localhost:8088/api/v4/graphql';
const INDEXER_WS = process.env.MN_INDEXER_WS ?? 'ws://localhost:8088/api/v4/graphql/ws';
const PROOF_SERVER = process.env.MN_PROOF_SERVER ?? 'http://localhost:6300';
const NODE_URL = process.env.MN_NODE ?? 'ws://localhost:9944';

// The Midnight dev preset mints to this seed at genesis. Overridable so a
// funded wallet can be pointed at instead.
const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000001';

async function main() {
  const seedHex = process.argv[2] ?? process.env.MIDNIGHT_SEED ?? GENESIS_SEED;
  setNetworkId('undeployed');
  console.log(`network   : ${getNetworkId()}`);
  console.log(`indexer   : ${INDEXER}`);
  console.log(`node      : ${NODE_URL}`);
  console.log(`seed      : ${seedHex.slice(0, 8)}… (${seedHex.length} chars)\n`);

  const hd = HDWallet.fromSeed(Buffer.from(seedHex, 'hex'));
  if (hd.type !== 'seedOk') throw new Error(`bad seed: ${hd.type}`);

  const derived = hd.hdWallet
    .selectAccount(0)
    .selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust])
    .deriveKeysAt(0);
  if (derived.type !== 'keysDerived') throw new Error(`key derivation failed: ${derived.type}`);
  hd.hdWallet.clear();

  const keys = derived.keys;
  const shieldedSecretKeys = ledger.ZswapSecretKeys.fromSeed(keys[Roles.Zswap]);
  const dustSecretKey = ledger.DustSecretKey.fromSeed(keys[Roles.Dust]);
  const keystore = createKeystore(keys[Roles.NightExternal], getNetworkId());

  const conn = { indexerHttpUrl: INDEXER, indexerWsUrl: INDEXER_WS };

  const shielded = ShieldedWallet({
    networkId: getNetworkId(),
    indexerClientConnection: conn,
    provingServerUrl: new URL(PROOF_SERVER),
    relayURL: new URL(NODE_URL),
  }).startWithSecretKeys(shieldedSecretKeys);

  const unshielded = UnshieldedWallet({
    networkId: getNetworkId(),
    indexerClientConnection: conn,
    txHistoryStorage: new InMemoryTransactionHistoryStorage(),
  }).startWithPublicKey(PublicKey.fromKeyStore(keystore));

  const dust = DustWallet({
    networkId: getNetworkId(),
    costParameters: { additionalFeeOverhead: 300_000_000_000_000n, feeBlocksMargin: 5 },
    indexerClientConnection: conn,
    provingServerUrl: new URL(PROOF_SERVER),
    relayURL: new URL(NODE_URL),
  }).startWithSecretKey(dustSecretKey, ledger.LedgerParameters.initialParameters().dust);

  const wallet = new WalletFacade(shielded, unshielded, dust);
  await wallet.start(shieldedSecretKeys, dustSecretKey);

  console.log('syncing (60s cap)…');
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.filter((s: { isSynced: boolean }) => s.isSynced),
      Rx.timeout({ first: 60_000 })
    )
  ).catch(() => null);

  if (!state) {
    console.log('\n✗ wallet never reported synced — indexer or node not reachable');
    process.exit(2);
  }

  const s = state as {
    unshielded: { balances: Record<string, bigint>; availableCoins: unknown[] };
    dust: { availableCoins: unknown[]; walletBalance: (d: Date) => bigint };
    shielded: { coinPublicKey: { toHexString(): string } };
  };
  const night = s.unshielded.balances[ledger.unshieldedToken().raw] ?? 0n;
  const dustBal = s.dust.walletBalance(new Date());

  console.log('\n✓ synced');
  console.log(`  address (unshielded) : ${keystore.getPublicKey?.().toString?.() ?? 'n/a'}`);
  console.log(`  coin public key      : ${s.shielded.coinPublicKey.toHexString().slice(0, 24)}…`);
  console.log(`  NIGHT balance        : ${night}`);
  console.log(`  NIGHT utxos          : ${s.unshielded.availableCoins.length}`);
  console.log(`  DUST balance         : ${dustBal}`);
  console.log(`  DUST coins           : ${s.dust.availableCoins.length}`);
  console.log();
  if (night === 0n && dustBal === 0n) {
    console.log('  → wallet is empty on this node. Deploying needs a funded seed.');
  } else if (dustBal === 0n) {
    console.log('  → has NIGHT but no DUST: the UTXOs need registering for generation.');
  } else {
    console.log('  → funded and able to pay fees. Deployment can proceed.');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('\n✗ probe failed:', err?.message ?? err);
  process.exit(1);
});
