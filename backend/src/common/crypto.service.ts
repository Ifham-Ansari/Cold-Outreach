import { Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './paths.js';

/** Encrypts saved SMTP passwords at rest with AES-256-GCM. */
@Injectable()
export class CryptoService {
  private cachedKey: Buffer | null = null;

  /**
   * Resolved on first use rather than at startup, so a missing ENCRYPTION_KEY
   * fails only the requests that need it and GET /api/health can report it.
   */
  private get key(): Buffer {
    this.cachedKey ??= createHash('sha256')
      .update(process.env.ENCRYPTION_KEY || loadOrCreateSecret())
      .digest();
    return this.cachedKey;
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data]
      .map((part) => part.toString('base64'))
      .join('.');
  }

  decrypt(payload: string): string {
    const [iv, tag, data] = payload
      .split('.')
      .map((part) => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  }
}

function loadOrCreateSecret(): string {
  // Vercel's filesystem is read-only and not shared between instances.
  if (process.env.VERCEL) throw new Error('ENCRYPTION_KEY is not set. Add it to the Vercel project environment variables.');
  const file = join(DATA_DIR, 'secret.key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();

  mkdirSync(DATA_DIR, { recursive: true });
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
