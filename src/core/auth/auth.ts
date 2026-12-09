import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AuthConfig, ModuleLogger } from '../types.js';
import type { UserRepository } from './user-repository.js';

export function loadOrCreateJwtSecret(dataDir: string): Buffer {
  const secretPath = path.join(dataDir, 'jwt-secret');

  try {
    return Buffer.from(fs.readFileSync(secretPath, 'utf8').trim(), 'base64url');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const secret = randomBytes(32);
  try {
    fs.writeFileSync(secretPath, secret.toString('base64url'), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    return secret;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return Buffer.from(fs.readFileSync(secretPath, 'utf8').trim(), 'base64url');
  }
}

export function seedInitialUser(
  users: UserRepository,
  seed: AuthConfig | undefined,
  logger: ModuleLogger,
): void {
  if (users.count() > 0 || !seed) return;

  users.create(seed);
  logger.info(`Created initial user "${seed.username}"`);
}
