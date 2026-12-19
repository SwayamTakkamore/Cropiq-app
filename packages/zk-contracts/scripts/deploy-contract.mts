/**
 * Deploys crop_insurance to a Midnight node and records the address.
 *
 *   npx tsx scripts/deploy-contract.mts
 *
 * Until now the contract was *executed* but never *deployed*: circuits ran
 * through compact-runtime against `dummyContractAddress()`, with the ledger
 * held in a module variable. Every assert was real and every constraint
 * genuinely enforced — but no proof was produced, nothing was submitted, and
 * the state died with the process.
 *
 * This puts it on a chain. The deploy transaction is proved by the proof
 * server, paid for in DUST, and submitted to the node; from then on the
 * ledger lives on-chain and is read back through the indexer.
 *
 * The address is written to data/deployment.json, which the service reads at
 * boot. Redeploy after any change to the Compact source — the verifier key
 * changes with it, and proofs made against the old key will not verify.
 */

import { WebSocket } from 'ws';
// Before any wallet import: sync happens over GraphQL subscriptions, which
// fail silently in Node without a global WebSocket.
(globalThis as unknown as { WebSocket: unknown }).WebSocket = WebSocket;

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as Rx from 'rxjs';
import * as ledger from '@midnight-ntwrk/ledger-v8';
import { setNetworkId, getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { HDWallet, Roles } from '@midnight-ntwrk/wallet-sdk-hd';
import { ShieldedWallet } from '@midnight-ntwrk/wallet-sdk-shielded';
import {
  UnshieldedWallet,
  createKeystore,
  PublicKey,
  InMemoryTransactionHistoryStorage,
} from '@midnight-ntwrk/wallet-sdk-unshielded-wallet';
import { DustWallet } from '@midnight-ntwrk/wallet-sdk-dust-wallet';
import { WalletFacade } from '@midnight-ntwrk/wallet-sdk-facade';
import { deployContract } from '@midnight-ntwrk/midnight-js-contracts';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
// Imported through midnight-js-protocol on purpose. There are two copies of
// compact-js in the tree (2.5.0 at the top level, 2.5.1 nested under the
// protocol package), and a CompiledContract built from one is not recognised
// by the other — it fails deep inside the effect runtime reading `.ctor` of
// undefined. Use the instance the deploy path itself uses.
import { CompiledContract as CC } from '@midnight-ntwrk/midnight-js-protocol/compact-js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MANAGED = path.join(ROOT, 'contracts/managed/crop_insurance');

const INDEXER = process.env.MN_INDEXER ?? 'http://localhost:8088/api/v4/graphql';
const INDEXER_WS = process.env.MN_INDEXER_WS ?? 'ws://localhost:8088/api/v4/graphql/ws';
const PROOF_SERVER = process.env.MN_PROOF_SERVER ?? 'http://localhost:6300';
const NODE_URL = process.env.MN_NODE ?? 'ws://localhost:9944';
const NETWORK = (process.env.MIDNIGHT_NETWORK ?? 'undeployed') as 'undeployed';
// The dev preset mints to this at genesis. Override for any other network.
const SEED = process.env.MIDNIGHT_SEED
  ?? '0000000000000000000000000000000000000000000000000000000000000001';
const THRESHOLD_BPS = BigInt(process.env.INSURED_THRESHOLD_BPS ?? '3000');

const PRIVATE_STATE_ID = 'cropiqFarmerState';

// The same witness bindings the in-process prover uses. They read the private
// state and hand the circuit values that never enter the public transcript.
const witnesses = {
  farmerSecretKey: (ctx: { privateState: { secretKey: Uint8Array } }) => [
    ctx.privateState,
    ctx.privateState.secretKey,
  ],
  landDeedHash: (ctx: { privateState: { deedHash: Uint8Array } }) => [
    ctx.privateState,
    ctx.privateState.deedHash,
  ],
  measuredLossBps: (ctx: { privateState: { lossBps: bigint } }) => [
    ctx.privateState,
    ctx.privateState.lossBps,
  ],
};

/** Password for the encrypted private-state store.
 *
 *  From the environment in any real deployment. Failing that, a random one is
 *  generated once and kept at 0600 alongside the store — losing it only costs
 *  the local cache, which is rebuilt from the chain, so a dev machine should
 *  not be blocked on secret management it does not have.
 */
function privateStatePassword(): string {
  const fromEnv = process.env.PRIVATE_STATE_PASSWORD?.trim();
  if (fromEnv) {
    if (fromEnv.length < 16) throw new Error('PRIVATE_STATE_PASSWORD must be 16+ characters');
    return fromEnv;
  }
  const file = path.join(ROOT, 'data', '.private-state-password');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const generated = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, generated + '\n', { mode: 0o600 });
  console.log(`  generated a private-state password at ${path.relative(ROOT, file)}`);
  return generated;
}

async function buildWallet() {
  const hd = HDWallet.fromSeed(Buffer.from(SEED, 'hex')) as {
    type: string;
    hdWallet: {
      selectAccount(i: number): {
        selectRoles(r: unknown[]): { deriveKeysAt(i: number): { type: string; keys: never } };
      };
      clear(): void;
    };
  };
  if (hd.type !== 'seedOk') throw new Error(`bad MIDNIGHT_SEED (${hd.type})`);

  const derived = hd.hdWallet
    .selectAccount(0)
    .selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust])
    .deriveKeysAt(0);
  if (derived.type !== 'keysDerived') throw new Error(`key derivation failed (${derived.type})`);
  hd.hdWallet.clear();

  const keys = derived.keys as Record<number, Uint8Array>;
  const shieldedSecretKeys = ledger.ZswapSecretKeys.fromSeed(keys[Roles.Zswap]);
  const dustSecretKey = ledger.DustSecretKey.fromSeed(keys[Roles.Dust]);
  const keystore = createKeystore(keys[Roles.NightExternal], getNetworkId());

  const configuration = {
    networkId: getNetworkId(),
    indexerClientConnection: { indexerHttpUrl: INDEXER, indexerWsUrl: INDEXER_WS },
    provingServerUrl: new URL(PROOF_SERVER),
    relayURL: new URL(NODE_URL),
  };

  const wallet = await (WalletFacade as unknown as {
    init(p: unknown): Promise<Record<string, (...a: unknown[]) => unknown>>;
  }).init({
    configuration,
    shielded: (cfg: unknown) =>
      (ShieldedWallet(cfg as never) as { startWithSecretKeys(k: unknown): unknown })
        .startWithSecretKeys(shieldedSecretKeys),
    unshielded: (cfg: object) =>
      (UnshieldedWallet({
        ...cfg,
        txHistoryStorage: new InMemoryTransactionHistoryStorage(),
      } as never) as { startWithPublicKey(k: unknown): unknown })
        .startWithPublicKey(PublicKey.fromKeyStore(keystore)),
    dust: (cfg: object) =>
      (DustWallet({
        ...cfg,
        costParameters: { additionalFeeOverhead: 300_000_000_000_000n, feeBlocksMargin: 5 },
      } as never) as { startWithSecretKey(k: unknown, p: unknown): unknown })
        .startWithSecretKey(dustSecretKey, ledger.LedgerParameters.initialParameters().dust),
  });

  await (wallet as unknown as { start(a: unknown, b: unknown): Promise<void> })
    .start(shieldedSecretKeys, dustSecretKey);

  return { wallet, shieldedSecretKeys, dustSecretKey, keystore };
}

async function main() {
  setNetworkId(NETWORK);
  console.log(`network        : ${getNetworkId()}`);
  console.log(`node           : ${NODE_URL}`);
  console.log(`indexer        : ${INDEXER}`);
  console.log(`proof server   : ${PROOF_SERVER}`);
  console.log(`threshold      : ${THRESHOLD_BPS} bps\n`);

  console.log('building wallet…');
  const { wallet, shieldedSecretKeys, dustSecretKey, keystore } = await buildWallet();

  console.log('syncing…');
  const w = wallet as unknown as { state(): Rx.Observable<never> };
  const state = (await Rx.firstValueFrom(
    w.state().pipe(
      Rx.filter((s: { isSynced: boolean }) => s.isSynced),
      Rx.timeout({ first: 120_000 })
    ) as Rx.Observable<never>
  )) as unknown as {
    unshielded: { balances: Record<string, bigint> };
    dust: { availableCoins: unknown[] };
    shielded: {
      coinPublicKey: { toHexString(): string };
      encryptionPublicKey: { toHexString(): string };
    };
  };

  const night = state.unshielded.balances[ledger.unshieldedToken().raw] ?? 0n;
  console.log(`  NIGHT ${night} · DUST coins ${state.dust.availableCoins.length}`);
  if (state.dust.availableCoins.length === 0) {
    console.error('\n✗ no DUST — the wallet cannot pay for a transaction.');
    console.error('  Register its NIGHT UTXOs for DUST generation first.');
    process.exit(2);
  }

  const walletProvider = {
    getCoinPublicKey: () => state.shielded.coinPublicKey.toHexString(),
    getEncryptionPublicKey: () => state.shielded.encryptionPublicKey.toHexString(),
    async balanceTx(tx: unknown, ttl?: Date) {
      const facade = wallet as unknown as {
        balanceUnboundTransaction(t: unknown, k: unknown, o: unknown): Promise<unknown>;
        finalizeRecipe(r: unknown): Promise<unknown>;
      };
      const recipe = await facade.balanceUnboundTransaction(
        tx,
        { shieldedSecretKeys, dustSecretKey },
        { ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000) }
      );
      return facade.finalizeRecipe(recipe);
    },
    submitTx: (tx: unknown) =>
      (wallet as unknown as { submitTransaction(t: unknown): Promise<string> })
        .submitTransaction(tx),
  };

  const zkConfigProvider = new NodeZkConfigProvider(MANAGED);
  const providers = {
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: 'cropiq-private-state',
      // The store holds witness material — farmer secret keys and deed
      // hashes — so the SDK insists it be encrypted at rest. Same posture as
      // privateState.ts already takes for the in-process store.
      privateStoragePasswordProvider: () => privateStatePassword(),
      // Scopes the store to this wallet so two accounts on one machine cannot
      // read each other's witness material.
      accountId: state.shielded.coinPublicKey.toHexString(),
    }),
    publicDataProvider: indexerPublicDataProvider(INDEXER, INDEXER_WS),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(PROOF_SERVER, zkConfigProvider as never),
    walletProvider,
    midnightProvider: walletProvider,
  };

  const contractModule = await import(
    path.join(MANAGED, 'contract/index.js')
  ) as { Contract: never; default?: { Contract: never } };
  const Ctor = (contractModule.Contract ?? contractModule.default?.Contract) as never;

  const compiledContract = CC.make('crop_insurance', Ctor).pipe(
    (c: never) => (CC.withWitnesses as never as (w: unknown) => (s: never) => never)(witnesses)(c),
    (c: never) => (CC.withCompiledFileAssets as never as (p: string) => (s: never) => never)(MANAGED)(c)
  );

  console.log('\ndeploying (proving, balancing, submitting)…');
  const started = Date.now();
  const deployed = await deployContract(providers as never, {
    compiledContract,
    args: [THRESHOLD_BPS],
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: {
      secretKey: new Uint8Array(32),
      deedHash: new Uint8Array(32),
      lossBps: 0n,
    },
  } as never);

  const address = (deployed as unknown as {
    deployTxData: { public: { contractAddress: string; txId?: string; blockHeight?: number } };
  }).deployTxData.public;

  console.log(`\n✓ deployed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(`  address     : ${address.contractAddress}`);
  console.log(`  tx          : ${address.txId ?? 'n/a'}`);
  console.log(`  block       : ${address.blockHeight ?? 'n/a'}`);

  const out = path.join(ROOT, 'data');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'deployment.json');
  fs.writeFileSync(file, JSON.stringify({
    network: getNetworkId(),
    contractAddress: address.contractAddress,
    txId: address.txId ?? null,
    blockHeight: address.blockHeight ?? null,
    insuredThresholdBps: Number(THRESHOLD_BPS),
    privateStateId: PRIVATE_STATE_ID,
    deployedAt: new Date().toISOString(),
    node: NODE_URL,
    indexer: INDEXER,
  }, null, 2) + '\n');
  console.log(`  recorded in : ${path.relative(ROOT, file)}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\n✗ deploy failed:', err?.message ?? err);
  if (err?.stack) console.error(String(err.stack).split('\n').slice(1, 5).join('\n'));
  process.exit(1);
});
