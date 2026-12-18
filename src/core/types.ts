import type { IncomingMessage, ServerResponse } from 'node:http';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  json: (data: unknown, status?: number) => void;
  text: (data: string, status?: number) => void;
  error: (message: string, status?: number) => void;
}

export type RouteHandler = (ctx: RequestContext) => void | Promise<void>;

export interface RouteOptions {
  /** Skip automatic JSON/text body buffering so the handler can stream `ctx.req` directly. */
  rawBody?: boolean;
}

export interface ScopedRouter {
  get(path: string, handler: RouteHandler, options?: RouteOptions): void;
  post(path: string, handler: RouteHandler, options?: RouteOptions): void;
  put(path: string, handler: RouteHandler, options?: RouteOptions): void;
  patch(path: string, handler: RouteHandler, options?: RouteOptions): void;
  delete(path: string, handler: RouteHandler, options?: RouteOptions): void;
}

export type ModuleCategory =
  'apps' | 'files' | 'network' | 'devices' | 'intelligence' | 'system';

export type ModuleStatus =
  'registered' | 'initialized' | 'running' | 'stopped' | 'error';

export type HealthState = 'healthy' | 'degraded' | 'stopped' | 'error';

export interface ModuleHealth {
  status: HealthState;
  message?: string;
  details?: Record<string, unknown>;
}

export interface ModuleLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
}

export interface EventBusLike {
  on<T = unknown>(
    event: string,
    listener: (payload: T) => void | Promise<void>,
  ): () => void;
  once<T = unknown>(
    event: string,
    listener: (payload: T) => void | Promise<void>,
  ): void;
  emit<T = unknown>(event: string, payload: T): void;
}

export interface TlsConfig {
  certPath: string;
  keyPath: string;
}

export interface AuthConfig {
  username: string;
  password: string;
}

export interface AuthenticatedIdentity {
  id: string | number;
  username: string;
}

export interface CredentialValidator {
  validateLogin(
    username: string,
    password: string,
  ): AuthenticatedIdentity | undefined;
}

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  modulesDir: string;
  installedModulesDir: string;
  publicDir: string;
  logLevel: LogLevel;
  maxBodyBytes: number;
  filesMaxUploadMb: number;
  allowInsecureNetwork: boolean;
  tls?: TlsConfig;
  auth?: AuthConfig;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ModuleContext {
  moduleId: string;
  router: ScopedRouter;
  events: EventBusLike;
  logger: ModuleLogger;
  dataDir: string;
  config: Readonly<ServerConfig>;
}

export interface ModuleDefinition {
  id: string;
  name: string;
  version: string;
  description: string;
  category: ModuleCategory;
  navLabel?: string;
  init(ctx: ModuleContext): void | Promise<void>;
  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
  health?(): ModuleHealth | Promise<ModuleHealth>;
}

export type ModuleOrigin = 'core' | 'external';

export interface ModuleSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  category: ModuleCategory;
  navLabel: string;
  status: ModuleStatus;
  health: ModuleHealth;
  startedAt: string | null;
  lastError: string | null;
  baseRoute: string;
  uiEntry: string | null;
  origin: ModuleOrigin;
  removable: boolean;
}
