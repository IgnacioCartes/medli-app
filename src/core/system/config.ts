import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AuthConfig,
  LogLevel,
  ServerConfig,
  TlsConfig,
} from '../types.js';

const CORE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_OR_DIST_DIR = path.resolve(CORE_DIR, '..', '..');
const ROOT_DIR = path.resolve(SRC_OR_DIST_DIR, '..');

function parseLogLevel(value: string | undefined): LogLevel {
  if (
    value === 'debug' ||
    value === 'info' ||
    value === 'warn' ||
    value === 'error'
  ) {
    return value;
  }
  return 'info';
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

function parseBoolean(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  ) {
    return true;
  }

  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (!match) return false;

  const octets = match.slice(1).map(Number);
  return (
    octets.every((octet) => octet >= 0 && octet <= 255) && octets[0] === 127
  );
}

function parseAuthConfig(): AuthConfig | undefined {
  const username = process.env['AUTH_USERNAME']?.trim();
  const password = process.env['AUTH_PASSWORD'];

  if (!username && !password) return undefined;
  if (!username || !password) {
    throw new Error(
      'Both AUTH_USERNAME and AUTH_PASSWORD must be set to enable authentication',
    );
  }
  if (username.includes(':')) {
    throw new Error('AUTH_USERNAME cannot contain a colon');
  }

  return { username, password };
}

function parseTlsConfig(): TlsConfig | undefined {
  const cert = process.env['TLS_CERT']?.trim();
  const key = process.env['TLS_KEY']?.trim();

  if (!cert && !key) return undefined;
  if (!cert || !key) {
    throw new Error('Both TLS_CERT and TLS_KEY must be set to enable HTTPS');
  }

  return {
    certPath: path.resolve(cert),
    keyPath: path.resolve(key),
  };
}

export function loadConfig(): ServerConfig {
  const auth = parseAuthConfig();
  const tls = parseTlsConfig();
  const host = process.env['HOST']?.trim() || '127.0.0.1';
  const allowInsecureNetwork = parseBoolean(
    process.env['ALLOW_INSECURE_NETWORK'],
  );

  const dataDir = path.resolve(
    process.env['DATA_DIR'] ?? path.join(ROOT_DIR, 'data'),
  );

  if (!isLoopbackHost(host)) {
    if (!allowInsecureNetwork) {
      throw new Error(
        `Refusing to listen on non-loopback host "${host}" without ` +
          'ALLOW_INSECURE_NETWORK=true. Prefer a private VPN or an authenticated ' +
          'HTTPS reverse proxy to expose Medli Amp.',
      );
    }

    if (!tls) {
      throw new Error(
        'Direct non-loopback binding requires TLS_CERT and TLS_KEY so credentials are encrypted',
      );
    }
  }

  return {
    port: parsePort(process.env['PORT'], 8800),
    host,
    dataDir,
    modulesDir: path.resolve(
      process.env['MODULES_DIR'] ?? path.join(SRC_OR_DIST_DIR, 'modules'),
    ),
    installedModulesDir: path.resolve(
      process.env['INSTALLED_MODULES_DIR'] ??
        path.join(dataDir, 'installed-modules'),
    ),
    publicDir: path.resolve(
      process.env['PUBLIC_DIR'] ?? path.join(ROOT_DIR, 'public'),
    ),
    logLevel: parseLogLevel(process.env['LOG_LEVEL']),
    maxBodyBytes: 1024 * 1024, // 1 MiB default limit for lightweight phone operation
    filesMaxUploadMb: parsePositiveInteger(
      process.env['FILES_MAX_UPLOAD_MB'],
      100,
    ),
    allowInsecureNetwork,
    ...(tls ? { tls } : {}),
    ...(auth ? { auth } : {}),
  };
}
