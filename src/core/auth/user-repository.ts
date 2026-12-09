import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CreateUserInput, User } from './user.js';

const KEY_LENGTH = 64;
const HASH_PREFIX = 'scrypt';

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
}

function normalizeUsername(username: string): string {
  const normalized = username.trim();
  if (!normalized) throw new Error('Username cannot be empty');
  if (normalized.includes(':'))
    throw new Error('Username cannot contain a colon');
  return normalized;
}

function hashPassword(password: string): string {
  if (!password) throw new Error('Password cannot be empty');
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH);
  return `${HASH_PREFIX}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password: string, encodedHash: string): boolean {
  const [algorithm, saltValue, hashValue] = encodedHash.split('$');
  if (algorithm !== HASH_PREFIX || !saltValue || !hashValue) return false;

  try {
    const salt = Buffer.from(saltValue, 'base64');
    const expected = Buffer.from(hashValue, 'base64');
    const actual = scryptSync(password, salt, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class UserRepository {
  constructor(private readonly database: DatabaseSync) {}

  count(): number {
    const row = this.database
      .prepare('SELECT COUNT(*) AS count FROM users')
      .get() as { count: number };
    return row.count;
  }

  create(input: CreateUserInput): User {
    const username = normalizeUsername(input.username);
    const passwordHash = hashPassword(input.password);

    const result = this.database
      .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
      .run(username, passwordHash);
    const row = this.findRowById(Number(result.lastInsertRowid));
    if (!row) throw new Error('Created user could not be loaded');
    return toUser(row);
  }

  findByUsername(username: string): User | undefined {
    const row = this.findRowByUsername(username.trim());
    return row ? toUser(row) : undefined;
  }

  validateLogin(username: string, password: string): User | undefined {
    const row = this.findRowByUsername(username.trim());
    if (!row || !verifyPassword(password, row.password_hash)) return undefined;
    return toUser(row);
  }

  private findRowById(id: number): UserRow | undefined {
    return this.database.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      UserRow | undefined;
  }

  private findRowByUsername(username: string): UserRow | undefined {
    return this.database
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username) as UserRow | undefined;
  }
}
