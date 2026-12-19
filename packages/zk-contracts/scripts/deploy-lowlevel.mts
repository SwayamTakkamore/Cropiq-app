/**
 * Deploys crop_insurance by building the transaction directly, bypassing
 * compact-js.
 *
 *   npx tsx scripts/deploy-lowlevel.mts
 *
 * Why not the SDK's `deployContract`: it fails with "expected instance of
 * ContractMaintenanceAuthority". That is not a version mistake — it is a
 * packaging bug. `@midnight-ntwrk/compact-runtime` *exports* a
 * ContractMaintenanceAuthority class that is not the class its own
 * ContractState objects carry:
 *
 *     st.maintenanceAuthority.constructor === CR.ContractMaintenanceAuthority
 *     // -> false
 *
 * compact-js builds the authority from the export and assigns it to the
 * state, and the wasm setter rejects it. Constructing from
 * `state.maintenanceAuthority.constructor` instead succeeds, which is what
 * this script does.
 *
 * Crossing into ledger-v8 goes through serialize/deserialize rather than by
 * passing objects, for the same reason: the two sides hold different class
 * identities, and bytes are the only safe currency between them.
 */

import { WebSocket } from 'ws';
(globalThis as unknown as { WebSocket: unknown }).WebSocket = WebSocket;

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as Rx from 'rxjs';
import * as L8 from '@midnight-ntwrk/ledger-v8';
import {
  createConstructorContext,
  sampleSigningKey,
  signatureVerifyingKey,
} from '@midnight-ntwrk/compact-runtime';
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MANAGED = path.join(ROOT, 'contracts/managed/crop_insurance');

const INDEXER = process.env.MN_INDEXER ?? 'http://localhost:8088/api/v4/graphql';
const INDEXER_WS = process.env.MN_INDEXER_WS ?? 'ws://localhost:8088/api/v4/graphql/ws';
const PROOF_SERVER = process.env.MN_PROOF_SERVER ?? 'http://localhost:6300';
const NODE_URL = process.env.MN_NODE ?? 'ws://localhost:9944';
const SEED = process.env.MIDNIGHT_SEED
  ?? '0000000000000000000000000000000000000000000000000000000000000001';
const THRESHOLD_BPS = BigInt(process.env.INSURED_THRESHOLD_BPS ?? '3000');
const CIRCUITS = ['registerFarm', 'submitClaim', 'acknowledgeClaim'] as const;

const witnesses = {
  farmerSecretKey: (x: { privateState: { secretKey: Uint8Array } }) => [
    x.privateState, x.privateState.secretKey],
  landDeedHash: (x: { privateState: { deedHash: Uint8Array } }) => [
    x.privateState, x.privateState.deedHash],
  measuredLossBps: (x: { privateState: { lossBps: bigint } }) => [
    x.privateState, x.privateState.lossBps],
};

/** The contract's initial state, with the maintenance authority attached. */
async function buildContractState(signingKey: unknown) {
  const mod = await import('../contracts/managed/crop_insurance/contract/index.js') as {
    Contract: new (w: unknown) => {
      initialState(ctx: unknown, arg: bigint): { currentContractState: Record<string, unknown> };
    };
  };
  const state = new mod.Contract(witnesses).initialState(
    createConstructorContext(
      { secretKey: new Uint8Array(32), deedHash: new Uint8Array(32), lossBps: 0n },
      '0'.repeat(64)
    ),
    THRESHOLD_BPS
  ).currentContractState as {
    maintenanceAuthority: { constructor: new (k: unknown[], t: number, c: bigint) => unknown };
    serialize(): Uint8Array;
    operations(): unknown[];
    operation(name: unknown): { verifierKey: Uint8Array } | undefined;
    setOperation(name: unknown, op: unknown): void;
  };

  // Built from the class the state itself carries, not from the module
  // export. See the header — these are different classes.
  const NativeCMA = state.maintenanceAuthority.constructor;
  state.maintenanceAuthority = new NativeCMA(
    [signatureVerifyingKey(signingKey as never)], 1, 0n
  ) as never;

  // The constructor leaves every operation without a verifier key, and a node
  // will not accept a deploy whose circuits cannot be verified — it rejects
  // the submission with no detail, which is a long way from the cause.
  // Mutating the existing operation objects sidesteps constructing a
  // ContractOperation across the module boundary.
  for (const name of state.operations()) {
    const op = state.operation(name);
    if (!op) throw new Error(`no operation object for circuit ${String(name)}`);
    const keyFile = path.join(MANAGED, 'keys', `${String(name)}.verifier`);
    if (!fs.existsSync(keyFile)) {
      throw new Error(`missing compiled verifier key: ${path.relative(ROOT, keyFile)}`);
    }
    op.verifierKey = new Uint8Array(fs.readFileSync(keyFile));
    state.setOperation(name, op);
  }

  return state;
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
  const derived = hd.hdWallet.selectAccount(0)
    .selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust]).deriveKeysAt(0);
  if (derived.type !== 'keysDerived') throw new Error('key derivation failed');
  hd.hdWallet.clear();

  const keys = derived.keys as Record<number, Uint8Array>;
  const shieldedSecretKeys = L8.ZswapSecretKeys.fromSeed(keys[Roles.Zswap]);
  const dustSecretKey = L8.DustSecretKey.fromSeed(keys[Roles.Dust]);
  const keystore = createKeystore(keys[Roles.NightExternal], getNetworkId());

  const configuration = {
    networkId: getNetworkId(),
    indexerClientConnection: { indexerHttpUrl: INDEXER, indexerWsUrl: INDEXER_WS },
    provingServerUrl: new URL(PROOF_SERVER),
    relayURL: new URL(NODE_URL),
  };

  const wallet = await (WalletFacade as unknown as { init(p: unknown): Promise<unknown> }).init({
    configuration,
    shielded: (cfg: unknown) => {
      const built = ShieldedWallet(cfg as never) as { startWithSecretKeys(k: unknown): unknown };
      return built.startWithSecretKeys(shieldedSecretKeys);
    },
    unshielded: (cfg: object) => {
      const built = UnshieldedWallet({
        ...cfg,
        txHistoryStorage: new InMemoryTransactionHistoryStorage(),
      } as never) as { startWithPublicKey(k: unknown): unknown };
      return built.startWithPublicKey(PublicKey.fromKeyStore(keystore));
    },
    dust: (cfg: object) => {
      const built = DustWallet({
        ...cfg,
        costParameters: { additionalFeeOverhead: 300_000_000_000_000n, feeBlocksMargin: 5 },
      } as never) as { startWithSecretKey(k: unknown, p: unknown): unknown };
      return built.startWithSecretKey(dustSecretKey, L8.LedgerParameters.initialParameters().dust);
    },
  });
  await (wallet as { start(a: unknown, b: unknown): Promise<void> })
    .start(shieldedSecretKeys, dustSecretKey);
  return { wallet, shieldedSecretKeys, dustSecretKey, keystore };
}

async function main() {
  setNetworkId('undeployed');
  console.log(`network      : ${getNetworkId()}`);
  console.log(`node         : ${NODE_URL}`);
  console.log(`threshold    : ${THRESHOLD_BPS} bps\n`);

  const signingKey = sampleSigningKey();
  console.log('building contract state…');
  const state = await buildContractState(signingKey);
  const stateBytes = state.serialize();
  console.log(`  state serialised: ${stateBytes.length} bytes`);
  const keyed = state.operations().filter((n) => {
    const op = state.operation(n);
    return op?.verifierKey && op.verifierKey.length > 0;
  });
  console.log(`  operations      : ${state.operations().length} (${keyed.length} with verifier keys)`);

  // Bytes are the only safe currency between the two module identities.
  const ledgerState = (L8.ContractState as unknown as {
    deserialize(b: Uint8Array): unknown;
  }).deserialize(stateBytes);
  console.log('  crossed into ledger-v8 ✓');

  const deploy = new (L8.ContractDeploy as unknown as new (s: unknown) => {
    address: string;
  })(ledgerState);
  console.log(`  contract address: ${deploy.address}`);

  console.log('\nbuilding wallet…');
  const { wallet, shieldedSecretKeys, dustSecretKey } = await buildWallet();
  console.log('syncing…');
  const st = (await Rx.firstValueFrom(
    (wallet as { state(): Rx.Observable<never> }).state().pipe(
      Rx.filter((s: { isSynced: boolean }) => s.isSynced),
      Rx.timeout({ first: 120_000 })
    )
  )) as unknown as { dust: { availableCoins: unknown[] } };
  console.log(`  DUST coins: ${st.dust.availableCoins.length}`);

  const ttl = new Date(Date.now() + 30 * 60 * 1000);
  const intent = (L8.Intent as unknown as { new(t: Date): { addDeploy(d: unknown): unknown } })
    .new(ttl);
  const withDeploy = (intent as { addDeploy(d: unknown): unknown }).addDeploy(deploy);

  const unproven = (L8.Transaction as unknown as {
    fromParts(net: string, g?: unknown, f?: unknown, i?: unknown): unknown;
  }).fromParts(getNetworkId(), undefined, undefined, withDeploy);
  console.log('  unproven transaction built ✓');

  console.log('\nbalancing, proving and submitting…');
  const facade = wallet as unknown as {
    balanceUnprovenTransaction(t: unknown, k: unknown, o: unknown): Promise<unknown>;
    finalizeRecipe(r: unknown): Promise<unknown>;
    submitTransaction(t: unknown): Promise<string>;
  };
  // Unproven, not unbound: the transaction built here has had no proof
  // generated yet. balanceUnboundTransaction expects one that has, and merging
  // the two kinds fails with "Both transactions need to be of the same type".
  const recipe = await facade.balanceUnprovenTransaction(
    unproven,
    { shieldedSecretKeys, dustSecretKey },
    { ttl }
  );
  const finalized = await facade.finalizeRecipe(recipe);
  const txId = await facade.submitTransaction(finalized);

  console.log(`\n✓ deployed`);
  console.log(`  address : ${deploy.address}`);
  console.log(`  tx      : ${txId}`);

  const file = path.join(ROOT, 'data', 'deployment.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    network: getNetworkId(),
    contractAddress: deploy.address,
    txId,
    insuredThresholdBps: Number(THRESHOLD_BPS),
    signingKey: Buffer.from(signingKey as never).toString('hex'),
    deployedAt: new Date().toISOString(),
    node: NODE_URL,
    indexer: INDEXER,
    circuits: CIRCUITS,
  }, null, 2) + '\n');
  console.log(`  recorded: ${path.relative(ROOT, file)}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\n✗ failed:', err?.message ?? err);
  if (err?.stack) console.error(String(err.stack).split('\n').slice(1, 6).join('\n'));
  process.exit(1);
});
