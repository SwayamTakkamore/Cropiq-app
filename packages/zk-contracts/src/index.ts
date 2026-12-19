import express from 'express';
import helmet from 'helmet';
import { createApiRouter } from './api';
import { CONFIG } from './config';
import { Ledger } from './ledger';
import { log } from './logger';
import { PrivateStateStore } from './privateState';
import { SatelliteClient } from './satellite';
import { ensureTransactionIndexes } from './transactions';
import { rehydrateClaims, rehydrateContractLedger } from './zk/rehydrate';

async function main() {
  // Witness material — deed hashes and farmer secret keys — stays sealed on
  // disk, deliberately. It is key material, not application data, and the
  // ledger's connection string must never be enough to forge a claim.
  const privateState = new PrivateStateStore(CONFIG.privateStateDir);
  const ledger = new Ledger();
  const satellite = new SatelliteClient(CONFIG.satelliteApi);

  await ledger.init();
  await ensureTransactionIndexes();
  log('info', 'ledger indexes ensured');

  // The contract's ledger is in-process and does not survive a restart, while
  // the registrations sealed on disk do. Without this replay every farm
  // registered before the last restart has its claim refused by the circuit's
  // own "farm is not registered" assert.
  await rehydrateContractLedger(privateState);

  // And the claims on top of them, so an insurer can still settle a claim
  // filed before the last restart. acknowledgeClaim asserts the claim is
  // eligible on the contract's own ledger, and that ledger is in-process too.
  await rehydrateClaims(privateState, await ledger.listClaims(), CONFIG.insuredThresholdBps);

  const repaired = await ledger.reconcileStatuses();
  if (repaired > 0) log('info', 'claim statuses reconciled against the journal', { repaired });

  const app = express();
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', createApiRouter({ satellite, privateState, ledger }));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      network: CONFIG.network,
      contract_address: CONFIG.contractAddress,
      synced: true,
    });
  });

  const port = parseInt(process.env.PORT ?? '8000', 10);
  app.listen(port, () => {
    log('info', `ZK Contracts API listening`, { port, network: CONFIG.network });
  });
}

main().catch((err) => {
  // A ledger that cannot reach its database must not serve requests: it would
  // accept claims and silently fail to record them.
  log('error', 'startup failed', { reason: (err as Error).message });
  process.exit(1);
});
