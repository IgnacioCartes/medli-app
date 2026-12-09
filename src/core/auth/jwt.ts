import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AuthenticatedIdentity } from '../types.js';

const ALGORITHM = 'HS256';
const ISSUER = 'medli-amp';

interface JwtHeader {
  alg: typeof ALGORITHM;
  typ: 'JWT';
}

interface JwtPayload {
  sub: string;
  uid: string | number;
  iss: typeof ISSUER;
  iat: number;
  exp: number;
  jti: string;
}

function encodeJson(value: JwtHeader | JwtPayload): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export class JwtService {
  constructor(
    private readonly secret: Buffer,
    private readonly lifetimeSeconds = 24 * 60 * 60,
  ) {
    if (secret.length < 32) {
      throw new Error('JWT signing secret must contain at least 32 bytes');
    }
  }

  issue(identity: AuthenticatedIdentity): string {
    const now = Math.floor(Date.now() / 1000);
    const header: JwtHeader = { alg: ALGORITHM, typ: 'JWT' };
    const payload: JwtPayload = {
      sub: identity.username,
      uid: identity.id,
      iss: ISSUER,
      iat: now,
      exp: now + this.lifetimeSeconds,
      jti: randomUUID(),
    };
    const unsigned = `${encodeJson(header)}.${encodeJson(payload)}`;
    return `${unsigned}.${this.sign(unsigned)}`;
  }

  verify(token: string): JwtPayload | undefined {
    const parts = token.split('.');
    if (parts.length !== 3) return undefined;
    const [encodedHeader, encodedPayload, signature] = parts;
    if (!encodedHeader || !encodedPayload || !signature) return undefined;

    const expected = Buffer.from(
      this.sign(`${encodedHeader}.${encodedPayload}`),
    );
    const actual = Buffer.from(signature);
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      return undefined;
    }

    try {
      const header = decodeJson(encodedHeader) as Partial<JwtHeader>;
      const payload = decodeJson(encodedPayload) as Partial<JwtPayload>;
      const now = Math.floor(Date.now() / 1000);
      if (
        header.alg !== ALGORITHM ||
        header.typ !== 'JWT' ||
        payload.iss !== ISSUER ||
        typeof payload.sub !== 'string' ||
        (typeof payload.uid !== 'string' && typeof payload.uid !== 'number') ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        typeof payload.jti !== 'string' ||
        payload.iat > now + 30 ||
        payload.exp <= now
      ) {
        return undefined;
      }
      return payload as JwtPayload;
    } catch {
      return undefined;
    }
  }

  getLifetimeSeconds(): number {
    return this.lifetimeSeconds;
  }

  private sign(value: string): string {
    return createHmac('sha256', this.secret)
      .update(value, 'utf8')
      .digest('base64url');
  }
}
