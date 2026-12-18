import http from 'node:http';
import https from 'node:https';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { JwtService } from '../auth/jwt.js';

import type {
  CredentialValidator,
  HttpMethod,
  ModuleLogger,
  RequestContext,
  RouteHandler,
  RouteOptions,
  ScopedRouter,
  TlsConfig,
} from '../types.js';

interface CompiledRoute {
  method: HttpMethod;
  pattern: string;
  segments: string[];
  handler: RouteHandler;
  rawBody: boolean;
}

interface StaticMount {
  urlPrefix: string;
  directory: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function normalizePath(rawPath: string): string {
  const withLeadingSlash = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith('/')) {
    return withLeadingSlash.slice(0, -1);
  }
  return withLeadingSlash;
}

function splitSegments(normalizedPath: string): string[] {
  if (normalizedPath === '/') return [];
  return normalizedPath.slice(1).split('/');
}

function matchSegments(
  routeSegments: string[],
  requestSegments: string[],
): Record<string, string> | null {
  if (routeSegments.length !== requestSegments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < routeSegments.length; i++) {
    const routeSeg = routeSegments[i];
    const reqSeg = requestSegments[i];
    if (routeSeg === undefined || reqSeg === undefined) return null;
    if (routeSeg.startsWith(':')) {
      params[routeSeg.slice(1)] = decodeURIComponent(reqSeg);
    } else if (routeSeg !== reqSeg) {
      return null;
    }
  }
  return params;
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  const method = req.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD' || method === 'DELETE') {
    return undefined;
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        reject(new Error(`Request body exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      const contentType = req.headers['content-type'] ?? '';
      if (
        contentType.includes('application/json') ||
        raw.startsWith('{') ||
        raw.startsWith('[')
      ) {
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new Error('Invalid JSON payload'));
        }
        return;
      }
      resolve(raw);
    });

    req.on('error', reject);
  });
}

export class HttpServer {
  private readonly routes: CompiledRoute[] = [];
  private readonly staticMounts: StaticMount[] = [];
  private readonly server: http.Server | https.Server;
  private readonly publicDir: string;
  private readonly maxBodyBytes: number;
  private readonly logger: ModuleLogger;
  private readonly auth?: CredentialValidator;
  private readonly jwt?: JwtService;

  constructor(options: {
    publicDir: string;
    maxBodyBytes: number;
    logger: ModuleLogger;
    tls?: TlsConfig;
    auth?: CredentialValidator;
    jwt?: JwtService;
  }) {
    this.publicDir = options.publicDir;
    this.maxBodyBytes = options.maxBodyBytes;
    this.logger = options.logger;
    this.auth = options.auth;
    this.jwt = options.jwt;
    if (this.auth && !this.jwt) {
      throw new Error('JWT service is required when authentication is enabled');
    }

    const requestListener = (
      req: http.IncomingMessage,
      res: http.ServerResponse,
    ): void => {
      void this.handleRequest(req, res);
    };

    const serverOptions = { maxHeaderSize: 16 * 1024 };
    if (options.tls) {
      const cert = fsSync.readFileSync(options.tls.certPath);
      const key = fsSync.readFileSync(options.tls.keyPath);
      this.server = https.createServer(
        { ...serverOptions, cert, key },
        requestListener,
      );
    } else {
      this.server = http.createServer(serverOptions, requestListener);
    }

    this.server.headersTimeout = 10_000;
    this.server.requestTimeout = 120_000;
    this.server.keepAliveTimeout = 5_000;
    this.server.maxRequestsPerSocket = 100;
  }

  mountStatic(rawUrlPrefix: string, directory: string): void {
    const urlPrefix = normalizePath(rawUrlPrefix);
    if (urlPrefix === '/' || urlPrefix.startsWith('/api/')) {
      throw new Error(`Invalid static mount prefix "${urlPrefix}"`);
    }
    if (this.staticMounts.some((mount) => mount.urlPrefix === urlPrefix)) {
      throw new Error(`Duplicate static mount prefix "${urlPrefix}"`);
    }
    this.staticMounts.push({ urlPrefix, directory: path.resolve(directory) });
  }

  addRoute(
    method: HttpMethod,
    rawPath: string,
    handler: RouteHandler,
    options?: RouteOptions,
  ): void {
    const pattern = normalizePath(rawPath);
    const segments = splitSegments(pattern);
    this.routes.push({
      method,
      pattern,
      segments,
      handler,
      rawBody: options?.rawBody ?? false,
    });
  }

  createScopedRouter(
    basePrefix: string,
    wrapHandler?: (handler: RouteHandler) => RouteHandler,
  ): ScopedRouter {
    const normalizedBase = normalizePath(basePrefix);

    const register = (
      method: HttpMethod,
      subPath: string,
      handler: RouteHandler,
      options?: RouteOptions,
    ): void => {
      const normalizedSub = normalizePath(subPath);
      const fullPath =
        normalizedSub === '/'
          ? normalizedBase
          : `${normalizedBase}${normalizedSub}`;
      const finalHandler = wrapHandler ? wrapHandler(handler) : handler;
      this.addRoute(method, fullPath, finalHandler, options);
    };

    return {
      get: (p, h, o) => register('GET', p, h, o),
      post: (p, h, o) => register('POST', p, h, o),
      put: (p, h, o) => register('PUT', p, h, o),
      patch: (p, h, o) => register('PATCH', p, h, o),
      delete: (p, h, o) => register('DELETE', p, h, o),
    };
  }

  async listen(port: number, host: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase() as HttpMethod;

    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; connect-src 'self'; object-src 'none'; " +
        "base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()',
    );
    if (this.server instanceof https.Server) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }

    const sendJson = (data: unknown, status = 200): void => {
      if (res.headersSent) return;
      const payload = JSON.stringify(data);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
      });
      res.end(payload);
    };

    const sendText = (data: string, status = 200): void => {
      if (res.headersSent) return;
      res.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(data),
      });
      res.end(data);
    };

    const sendError = (message: string, status = 500): void => {
      sendJson({ error: message, status }, status);
    };

    let url: URL;
    try {
      url = new URL(
        req.url ?? '/',
        `http://${req.headers.host ?? 'localhost'}`,
      );
    } catch {
      sendError('Invalid request URL', 400);
      return;
    }
    const pathname = normalizePath(url.pathname);
    const reqSegments = splitSegments(pathname);

    if (this.isCrossOriginStateChange(req, method)) {
      sendError('Cross-origin request rejected', 403);
      return;
    }

    if (this.auth && pathname === '/api/auth/login' && method === 'POST') {
      await this.handleLogin(req, res, sendError);
      return;
    }

    const authenticated = !this.auth || this.hasValidCredentials(req);
    if (this.auth && pathname === '/api/auth/logout' && method === 'POST') {
      this.handleLogout(req, res, sendJson);
      return;
    }

    const publicLoginAsset =
      pathname === '/login.html' ||
      pathname === '/login.js' ||
      pathname === '/styles.css';
    if (!authenticated && !publicLoginAsset) {
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        res.writeHead(303, {
          Location: '/login.html',
          'Cache-Control': 'no-store',
        });
        res.end();
      } else {
        sendError('Authentication required', 401);
      }
      return;
    }
    if (authenticated && pathname === '/login.html') {
      res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    try {
      for (const route of this.routes) {
        if (route.method !== method) continue;
        const params = matchSegments(route.segments, reqSegments);
        if (!params) continue;

        let body: unknown;
        if (!route.rawBody) {
          try {
            body = await readJsonBody(req, this.maxBodyBytes);
          } catch (err: unknown) {
            const msg =
              err instanceof Error ? err.message : 'Invalid request body';
            sendError(msg, 400);
            return;
          }
        }

        const ctx: RequestContext = {
          req,
          res,
          params,
          query: url.searchParams,
          body,
          json: sendJson,
          text: sendText,
          error: sendError,
        };

        await route.handler(ctx);
        if (!res.headersSent) {
          res.writeHead(204);
          res.end();
        }
        return;
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const servedFromMount = await this.tryServeStaticMount(pathname, res);
        if (servedFromMount) return;
        const served = await this.tryServeStatic(pathname, res);
        if (served) return;
      }

      sendError(`Not found: ${method} ${pathname}`, 404);
    } catch (err: unknown) {
      if (err instanceof URIError) {
        sendError('Invalid URL encoding', 400);
        return;
      }
      this.logger.error(`Unhandled error on ${method} ${pathname}:`, err);
      sendError('Internal server error', 500);
    }
  }

  private hasValidCredentials(req: http.IncomingMessage): boolean {
    if (!this.auth) return true;

    const token = this.getCookie(req, 'medli-amp_token');
    if (token && this.jwt?.verify(token)) return true;

    // Browsers can cache Basic credentials beyond the lifetime of a session.
    // A logout marker prevents those cached credentials from silently signing
    // the browser back in; form login clears the marker.
    if (this.getCookie(req, 'medli-amp_logged_out') === '1') return false;

    const authorization = req.headers.authorization;
    if (authorization?.startsWith('Bearer ')) {
      return this.jwt?.verify(authorization.slice(7)) !== undefined;
    }
    if (!authorization?.startsWith('Basic ')) return false;

    let decoded: string;
    try {
      decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
    } catch {
      return false;
    }

    const separator = decoded.indexOf(':');
    if (separator < 0) return false;

    const username = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    return this.auth.validateLogin(username, password) !== undefined;
  }

  private async handleLogin(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    sendError: (message: string, status?: number) => void,
  ): Promise<void> {
    let body: unknown;
    try {
      body = await readJsonBody(req, this.maxBodyBytes);
    } catch {
      sendError('Invalid login request', 400);
      return;
    }

    if (!this.auth || !body || typeof body !== 'object') {
      sendError('Invalid username or password', 401);
      return;
    }
    const credentials = body as Record<string, unknown>;
    if (
      typeof credentials['username'] !== 'string' ||
      typeof credentials['password'] !== 'string'
    ) {
      sendError('Invalid username or password', 401);
      return;
    }
    const identity = this.auth.validateLogin(
      credentials['username'],
      credentials['password'],
    );
    if (!identity || !this.jwt) {
      sendError('Invalid username or password', 401);
      return;
    }

    const token = this.jwt.issue(identity);
    const maxAgeSeconds = this.jwt.getLifetimeSeconds();
    const secure = this.server instanceof https.Server ? '; Secure' : '';
    const payload = JSON.stringify({ token, expiresIn: maxAgeSeconds });
    res.writeHead(200, {
      'Set-Cookie': [
        `medli-amp_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`,
        `medli-amp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
        `medli-amp_logged_out=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
      ],
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
    });
    res.end(payload);
  }

  private handleLogout(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    sendJson: (data: unknown, status?: number) => void,
  ): void {
    const secure = this.server instanceof https.Server ? '; Secure' : '';
    res.setHeader('Set-Cookie', [
      `medli-amp_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
      `medli-amp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
      `medli-amp_logged_out=1; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secure}`,
    ]);
    sendJson({ loggedOut: true });
  }

  private getCookie(
    req: http.IncomingMessage,
    name: string,
  ): string | undefined {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [key, ...value] = part.trim().split('=');
      if (key === name) return value.join('=');
    }
    return undefined;
  }

  private isCrossOriginStateChange(
    req: http.IncomingMessage,
    method: HttpMethod,
  ): boolean {
    if (
      method !== 'POST' &&
      method !== 'PUT' &&
      method !== 'PATCH' &&
      method !== 'DELETE'
    ) {
      return false;
    }

    const origin = req.headers.origin;
    if (!origin) return false;

    const host = req.headers.host;
    if (!host) return true;

    const protocol = this.server instanceof https.Server ? 'https' : 'http';
    return origin !== `${protocol}://${host}`;
  }

  private async tryServeStaticMount(
    pathname: string,
    res: http.ServerResponse,
  ): Promise<boolean> {
    for (const mount of this.staticMounts) {
      if (
        pathname !== mount.urlPrefix &&
        !pathname.startsWith(`${mount.urlPrefix}/`)
      ) {
        continue;
      }
      const relativePath = pathname.slice(mount.urlPrefix.length).replace(/^\//, '');
      return this.tryServeFile(mount.directory, relativePath, res);
    }
    return false;
  }

  private async tryServeStatic(
    pathname: string,
    res: http.ServerResponse,
  ): Promise<boolean> {
    const relativePath = pathname === '/' ? 'index.html' : pathname.slice(1);
    return this.tryServeFile(this.publicDir, relativePath, res);
  }

  private async tryServeFile(
    rootDirectory: string,
    relativePath: string,
    res: http.ServerResponse,
  ): Promise<boolean> {
    const resolved = path.resolve(rootDirectory, relativePath);
    const safePrefix = rootDirectory.endsWith(path.sep)
      ? rootDirectory
      : `${rootDirectory}${path.sep}`;
    if (resolved === rootDirectory || !resolved.startsWith(safePrefix)) {
      return false;
    }

    try {
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) return false;
      const content = await fs.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Content-Length': content.length,
      });
      res.end(content);
      return true;
    } catch {
      return false;
    }
  }
}
