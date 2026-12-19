/**
 * Private state store — AES-256-GCM sealed records on disk (doc 03 §6).
 *
 * Layout: {dir}/{namespace}/{id}.enc — every value encrypted; file names are
 * only identifiers. The encryption key comes from PRIVATE_STATE_KEY (64 hex
 * chars) or is generated once and kept in a 0600 keyfile inside the state dir.
 * In the full Midnight deployment the key derives from the wallet seed via
 * PBKDF2 and no server ever holds it.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export class PrivateStateStore {
  private key: Buffer;

  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const envKey = process.env.PRIVATE_STATE_KEY;
    if (envKey && /^[0-9a-fA-F]{64}$/.test(envKey)) {
      this.key = Buffer.from(envKey, 'hex');
    } else {
      const keyFile = path.join(dir, '.key');
      if (fs.existsSync(keyFile)) {
        this.key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
      } else {
        this.key = crypto.randomBytes(32);
        fs.writeFileSync(keyFile, this.key.toString('hex'), { mode: 0o600 });
      }
    }
  }

  private pathFor(namespace: string, id: string): string {
    const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
    const nsDir = path.join(this.dir, namespace);
    fs.mkdirSync(nsDir, { recursive: true, mode: 0o700 });
    return path.join(nsDir, `${safe}.enc`);
  }

  put(namespace: string, id: string, value: unknown): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    fs.writeFileSync(this.pathFor(namespace, id), sealed, { mode: 0o600 });
  }

  get<T>(namespace: string, id: string): T | null {
    const file = this.pathFor(namespace, id);
    if (!fs.existsSync(file)) return null;
    const sealed = fs.readFileSync(file);
    const iv = sealed.subarray(0, 12);
    const tag = sealed.subarray(12, 28);
    const ciphertext = sealed.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8')) as T;
  }

  /** Every record in a namespace.
   *
   *  A record that will not decrypt is skipped rather than thrown: this runs
   *  at boot to rebuild contract state, and one truncated write must not stop
   *  the service from starting.
   */
  list<T>(namespace: string): T[] {
    const nsDir = path.join(this.dir, namespace);
    if (!fs.existsSync(nsDir)) return [];
    const out: T[] = [];
    for (const file of fs.readdirSync(nsDir)) {
      if (!file.endsWith('.enc')) continue;
      try {
        const value = this.get<T>(namespace, file.replace(/\.enc$/, ''));
        if (value !== null) out.push(value);
      } catch {
        // Wrong key or a partial write.
      }
    }
    return out;
  }
}
