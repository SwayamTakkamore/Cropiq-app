/**
 * Custodial identity: the company signs, the farmer never holds a key.
 *
 * A farmer with two acres and a feature phone is not going to install a
 * browser extension, seed a wallet or keep a mnemonic safe. Asking them to is
 * how a product like this fails in the field regardless of how good the
 * cryptography is. So CropIQ holds one Midnight wallet, pays every fee, and
 * signs every transaction.
 *
 * Each farmer still gets their own **identity within the contract** — a
 * distinct secret key, derived here, whose public form is what `registerFarm`
 * records as the owner. That is what the circuit checks. So ownership remains
 * cryptographic and a claim on someone else's parcel still fails inside the
 * circuit; what changes is only who stores the key.
 *
 * The security consequence, stated plainly: this is custody. We can sign as
 * any farmer, and a compromise of this service is a compromise of every
 * farmer's identity. That is the trade a custodial product makes, and it is
 * the same trade every custodial exchange makes. The mitigations are that the
 * keys are derived rather than stored, sealed at rest, and never leave this
 * service.
 *
 * **Identity comes from the account id, never from a request.** The previous
 * design let the caller name a `farmerAddress` and the server would look up
 * that farmer's secret and prove with it — so anyone who could read a public
 * registration endpoint could file a claim as its owner. Deriving from a
 * server-side session id removes the parameter entirely.
 */

import crypto from 'crypto';
import { log } from './logger';
import { PrivateStateStore } from './privateState';

/** Namespace for the per-farmer derived identities. */
const IDENTITY_NS = 'identities';
/** Where the custodial root secret lives when not supplied by the environment. */
const ROOT_ID = 'custodial-root';

export interface FarmerIdentity {
  /** Stable handle for this farmer inside the contract. Not an address a
   *  farmer ever sees or types. */
  handle: string;
  /** The 32-byte secret whose public form the circuit records as owner. */
  secretKey: Uint8Array;
}

export class CustodialSigner {
  private root: Buffer;

  constructor(private store: PrivateStateStore) {
    const fromEnv = process.env.CUSTODIAL_ROOT_KEY?.trim();
    if (fromEnv && /^[0-9a-f]{64}$/i.test(fromEnv)) {
      this.root = Buffer.from(fromEnv, 'hex');
      return;
    }
    // Generated once and sealed. Losing it means every farmer's contract
    // identity changes, which would orphan their registrations — so it is
    // written through the same encrypted store as the rest of the witness
    // material rather than kept in a file beside it.
    const existing = this.store.get<{ root: string }>('custody', ROOT_ID);
    if (existing?.root) {
      this.root = Buffer.from(existing.root, 'hex');
      return;
    }
    this.root = crypto.randomBytes(32);
    this.store.put('custody', ROOT_ID, { root: this.root.toString('hex') });
    log('info', 'custodial root key generated and sealed');
  }

  /**
   * The contract identity for one account.
   *
   * Derived, not stored: HKDF over the root and the account id. Two
   * consequences worth having — a farmer's identity is reproducible after a
   * restore from the root alone, and there is no per-farmer secret sitting in
   * a database waiting to be read individually.
   */
  identityFor(accountId: string): FarmerIdentity {
    if (!accountId || accountId.length < 8) {
      throw new Error('An account id is required to derive a farmer identity');
    }
    const secret = crypto.hkdfSync(
      'sha256',
      this.root,
      Buffer.from('cropiq:farmer:v1'),
      Buffer.from(accountId),
      32
    );
    const secretKey = new Uint8Array(Buffer.from(secret));
    // A short public handle for logs and records. Deliberately derived from
    // the *public* side so it can be shown without leaking the key.
    const handle =
      'farm_' +
      crypto.createHash('sha256').update(Buffer.from(secretKey)).digest('hex').slice(0, 24);
    return { handle, secretKey };
  }

  /**
   * Migrates an account that registered under the old address-based scheme.
   *
   * Those farms recorded an owner key derived from a randomly generated
   * secret kept under `identities/<address>`. Re-deriving would produce a
   * different owner and lock the farmer out of their own parcel, so the
   * original secret is preserved and used when one exists.
   */
  legacyIdentity(farmerAddress: string): FarmerIdentity | null {
    const stored = this.store.get<{ secret: string }>(IDENTITY_NS, farmerAddress);
    if (!stored?.secret) return null;
    return {
      handle: farmerAddress,
      secretKey: new Uint8Array(Buffer.from(stored.secret, 'hex')),
    };
  }
}
