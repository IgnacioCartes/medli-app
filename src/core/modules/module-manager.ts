import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EventBus } from './event-bus.js';
import type { HttpServer } from '../server/http.js';
import { createLogger } from '../system/logger.js';
import type {
  ModuleContext,
  ModuleDefinition,
  ModuleHealth,
  ModuleLogger,
  ModuleOrigin,
  ModuleStatus,
  ModuleSummary,
  RouteHandler,
  ServerConfig,
} from '../types.js';

interface ManagedModule {
  definition: ModuleDefinition;
  status: ModuleStatus;
  startedAt: string | null;
  lastError: string | null;
  logger: ModuleLogger;
  dataDir: string;
  origin: ModuleOrigin;
  uiEntry: string | null;
}

interface ExternalModuleManifest {
  apiVersion: number;
  id: string;
  server: string;
  ui?: string;
}

interface PackageManifest {
  version?: unknown;
  medli?: unknown;
}

const MODULE_API_VERSION = 1;
const VALID_MODULE_ID = /^[a-z0-9][a-z0-9_-]*$/;

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function parseExternalManifest(value: unknown): ExternalModuleManifest | null {
  if (!value || typeof value !== 'object') return null;
  const manifest = value as Partial<ExternalModuleManifest>;
  if (
    manifest.apiVersion !== MODULE_API_VERSION ||
    typeof manifest.id !== 'string' ||
    !VALID_MODULE_ID.test(manifest.id) ||
    typeof manifest.server !== 'string' ||
    manifest.server.length === 0 ||
    (manifest.ui !== undefined &&
      (typeof manifest.ui !== 'string' || manifest.ui.length === 0))
  ) {
    return null;
  }
  return manifest as ExternalModuleManifest;
}

function isModuleDefinition(value: unknown): value is ModuleDefinition {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ModuleDefinition>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.version === 'string' &&
    typeof candidate.description === 'string' &&
    typeof candidate.category === 'string' &&
    typeof candidate.init === 'function'
  );
}

export class ModuleManager {
  private readonly modules = new Map<string, ManagedModule>();
  private readonly config: ServerConfig;
  private readonly http: HttpServer;
  private readonly events: EventBus;
  private readonly logger: ModuleLogger;

  constructor(options: {
    config: ServerConfig;
    http: HttpServer;
    events: EventBus;
    logger: ModuleLogger;
  }) {
    this.config = options.config;
    this.http = options.http;
    this.events = options.events;
    this.logger = options.logger;
  }

  register(
    definition: ModuleDefinition,
    options: { origin?: ModuleOrigin; uiEntry?: string | null } = {},
  ): void {
    if (!VALID_MODULE_ID.test(definition.id)) {
      throw new Error(
        `Invalid module id "${definition.id}". Use lowercase alphanumeric, "-" or "_".`,
      );
    }
    if (this.modules.has(definition.id)) {
      throw new Error(`Duplicate module id "${definition.id}".`);
    }

    const managed: ManagedModule = {
      definition,
      status: 'registered',
      startedAt: null,
      lastError: null,
      logger: createLogger(`mod:${definition.id}`, this.config.logLevel),
      dataDir: path.join(this.config.dataDir, 'modules', definition.id),
      origin: options.origin ?? 'core',
      uiEntry: options.uiEntry ?? null,
    };

    this.modules.set(definition.id, managed);
    this.logger.info(
      `Registered ${managed.origin} module "${definition.id}" v${definition.version}`,
    );
  }

  async loadFromDirectory(modulesDir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(modulesDir, { withFileTypes: true });
    } catch (err: unknown) {
      this.logger.warn(
        `Modules directory not readable (${modulesDir}): ${formatError(err)}`,
      );
      return;
    }

    const dirs = entries
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const dir of dirs) {
      const moduleFolder = path.join(modulesDir, dir.name);
      const entryFile = await this.resolveModuleEntry(moduleFolder);
      if (!entryFile) {
        this.logger.debug(
          `Skipping "${dir.name}": no index.js or index.ts found`,
        );
        continue;
      }

      try {
        const imported = (await import(
          pathToFileURL(entryFile).href
        )) as Record<string, unknown>;
        const candidate = imported['default'] ?? imported['moduleDefinition'];
        if (!isModuleDefinition(candidate)) {
          this.logger.warn(
            `Skipping "${dir.name}": entry does not export a valid ModuleDefinition`,
          );
          continue;
        }
        this.register(candidate, { origin: 'core' });
      } catch (err: unknown) {
        this.logger.error(`Failed to load module "${dir.name}":`, err);
      }
    }
  }

  async loadInstalledFromDirectory(modulesDir: string): Promise<void> {
    await fs.mkdir(modulesDir, { recursive: true });
    const entries = (await fs.readdir(modulesDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const packageRoot = path.join(modulesDir, entry.name);
      try {
        const packageJson = JSON.parse(
          await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'),
        ) as PackageManifest;
        const manifest = parseExternalManifest(packageJson.medli);
        if (!manifest) {
          this.logger.warn(
            `Skipping external module "${entry.name}": invalid or incompatible package.json#medli manifest`,
          );
          continue;
        }

        const serverEntry = path.resolve(packageRoot, manifest.server);
        if (!isPathInside(packageRoot, serverEntry)) {
          throw new Error('Server entry must be inside the module package');
        }
        const serverStat = await fs.stat(serverEntry);
        if (!serverStat.isFile()) throw new Error('Server entry is not a file');

        let uiEntry: string | null = null;
        if (manifest.ui) {
          const uiFile = path.resolve(packageRoot, manifest.ui);
          if (!isPathInside(packageRoot, uiFile)) {
            throw new Error('UI entry must be inside the module package');
          }
          const uiStat = await fs.stat(uiFile);
          if (!uiStat.isFile()) throw new Error('UI entry is not a file');
          const mountPath = `/installed-modules/${manifest.id}`;
          this.http.mountStatic(mountPath, path.dirname(uiFile));
          uiEntry = `${mountPath}/${path.basename(uiFile)}`;
        }

        const imported = (await import(
          pathToFileURL(serverEntry).href
        )) as Record<string, unknown>;
        const candidate = imported['default'] ?? imported['moduleDefinition'];
        if (!isModuleDefinition(candidate)) {
          throw new Error('Server entry does not export a valid ModuleDefinition');
        }
        if (candidate.id !== manifest.id) {
          throw new Error(
            `Manifest ID "${manifest.id}" does not match exported ID "${candidate.id}"`,
          );
        }
        if (
          typeof packageJson.version === 'string' &&
          candidate.version !== packageJson.version
        ) {
          throw new Error(
            `Package version "${packageJson.version}" does not match exported version "${candidate.version}"`,
          );
        }
        this.register(candidate, { origin: 'external', uiEntry });
      } catch (err: unknown) {
        this.logger.error(
          `Failed to load external module "${entry.name}": ${formatError(err)}`,
        );
      }
    }
  }

  async initAll(): Promise<void> {
    for (const managed of this.modules.values()) {
      await this.initModule(managed);
    }
  }

  async startAll(): Promise<void> {
    for (const managed of this.modules.values()) {
      if (managed.status === 'initialized' || managed.status === 'stopped') {
        await this.startManagedModule(managed);
      }
    }
  }

  async stopAll(): Promise<void> {
    const list = Array.from(this.modules.values()).reverse();
    for (const managed of list) {
      if (managed.status === 'running') {
        await this.stopManagedModule(managed);
      }
    }
  }

  async startModule(id: string): Promise<boolean> {
    const managed = this.modules.get(id);
    if (!managed) return false;
    if (managed.status === 'running') return true;
    if (managed.status === 'registered' || managed.status === 'error') {
      const initialized = await this.initModule(managed);
      if (!initialized) return false;
    }
    if (managed.status === 'initialized' || managed.status === 'stopped') {
      return this.startManagedModule(managed);
    }
    return false;
  }

  async stopModule(id: string): Promise<boolean> {
    const managed = this.modules.get(id);
    if (!managed) return false;
    if (managed.status !== 'running') return true;
    return this.stopManagedModule(managed);
  }

  async restartModule(id: string): Promise<boolean> {
    const managed = this.modules.get(id);
    if (!managed) return false;
    if (managed.status === 'running') {
      await this.stopManagedModule(managed);
    }
    return this.startModule(id);
  }

  async getSummaries(): Promise<ModuleSummary[]> {
    const summaries: ModuleSummary[] = [];
    for (const managed of this.modules.values()) {
      const [health, coreUiEntry] = await Promise.all([
        this.evaluateHealth(managed),
        managed.origin === 'core'
          ? this.resolveUiEntry(managed.definition.id)
          : Promise.resolve(null),
      ]);
      summaries.push({
        id: managed.definition.id,
        name: managed.definition.name,
        version: managed.definition.version,
        description: managed.definition.description,
        category: managed.definition.category,
        navLabel: managed.definition.navLabel ?? managed.definition.name,
        status: managed.status,
        health,
        startedAt: managed.startedAt,
        lastError: managed.lastError,
        baseRoute: `/api/modules/${managed.definition.id}`,
        uiEntry: managed.uiEntry ?? coreUiEntry,
        origin: managed.origin,
        removable: managed.origin === 'external',
      });
    }
    return summaries;
  }

  hasModule(id: string): boolean {
    return this.modules.has(id);
  }

  private async resolveUiEntry(id: string): Promise<string | null> {
    const viewPath = path.join(this.config.publicDir, 'modules', id, 'view.js');
    try {
      const stat = await fs.stat(viewPath);
      if (stat.isFile()) {
        return `/modules/${id}/view.js`;
      }
    } catch {
      // No UI view provided for this module
    }
    return null;
  }

  private async resolveModuleEntry(
    moduleFolder: string,
  ): Promise<string | null> {
    for (const filename of ['index.js', 'index.ts']) {
      const fullPath = path.join(moduleFolder, filename);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.isFile()) return fullPath;
      } catch {
        // File does not exist, try next
      }
    }
    return null;
  }

  private async initModule(managed: ManagedModule): Promise<boolean> {
    const { id } = managed.definition;
    try {
      await fs.mkdir(managed.dataDir, { recursive: true });

      const guardWrapper = (handler: RouteHandler): RouteHandler => {
        return async (ctx) => {
          if (managed.status !== 'running') {
            ctx.error(`Module "${id}" is currently ${managed.status}`, 503);
            return;
          }
          try {
            await handler(ctx);
          } catch (err: unknown) {
            const msg = formatError(err);
            managed.lastError = msg;
            managed.logger.error('Route handler failed:', err);
            ctx.error(`Module "${id}" internal error`, 500);
          }
        };
      };

      const router = this.http.createScopedRouter(
        `/api/modules/${id}`,
        guardWrapper,
      );
      const context: ModuleContext = {
        moduleId: id,
        router,
        events: this.events,
        logger: managed.logger,
        dataDir: managed.dataDir,
        config: Object.freeze({ ...this.config }),
      };

      await managed.definition.init(context);
      managed.status = 'initialized';
      managed.lastError = null;
      this.logger.info(`Initialized module "${id}"`);
      return true;
    } catch (err: unknown) {
      managed.status = 'error';
      managed.lastError = formatError(err);
      this.logger.error(`Failed to initialize module "${id}":`, err);
      this.events.emit('module:error', {
        moduleId: id,
        phase: 'init',
        error: managed.lastError,
      });
      return false;
    }
  }

  private async startManagedModule(managed: ManagedModule): Promise<boolean> {
    const { id } = managed.definition;
    try {
      if (managed.definition.start) {
        await managed.definition.start();
      }
      managed.status = 'running';
      managed.startedAt = new Date().toISOString();
      managed.lastError = null;
      this.logger.info(`Started module "${id}"`);
      this.events.emit('module:started', { moduleId: id });
      return true;
    } catch (err: unknown) {
      managed.status = 'error';
      managed.lastError = formatError(err);
      this.logger.error(`Failed to start module "${id}":`, err);
      this.events.emit('module:error', {
        moduleId: id,
        phase: 'start',
        error: managed.lastError,
      });
      return false;
    }
  }

  private async stopManagedModule(managed: ManagedModule): Promise<boolean> {
    const { id } = managed.definition;
    try {
      if (managed.definition.stop) {
        await managed.definition.stop();
      }
      managed.status = 'stopped';
      managed.startedAt = null;
      this.logger.info(`Stopped module "${id}"`);
      this.events.emit('module:stopped', { moduleId: id });
      return true;
    } catch (err: unknown) {
      managed.status = 'error';
      managed.lastError = formatError(err);
      this.logger.error(`Error stopping module "${id}":`, err);
      this.events.emit('module:error', {
        moduleId: id,
        phase: 'stop',
        error: managed.lastError,
      });
      return false;
    }
  }

  private async evaluateHealth(managed: ManagedModule): Promise<ModuleHealth> {
    if (managed.status === 'error') {
      return { status: 'error', message: managed.lastError ?? 'Module error' };
    }
    if (managed.status === 'stopped') {
      return { status: 'stopped', message: 'Module is stopped' };
    }
    if (managed.status !== 'running') {
      return { status: 'degraded', message: `Module state: ${managed.status}` };
    }
    if (!managed.definition.health) {
      return { status: 'healthy' };
    }
    try {
      return await managed.definition.health();
    } catch (err: unknown) {
      return {
        status: 'error',
        message: `Health check failed: ${formatError(err)}`,
      };
    }
  }
}
