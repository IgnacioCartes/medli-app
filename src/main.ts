import {
  EventBus,
  HttpServer,
  JwtService,
  ModuleManager,
  SettingsRepository,
  UserRepository,
  createLogger,
  getSystemOverview,
  initializeDatabase,
  isLoopbackHost,
  loadConfig,
  loadOrCreateJwtSecret,
  seedInitialUser,
} from './core/index.js';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger('core', config.logLevel);
  const events = new EventBus(logger);
  const database = initializeDatabase(config.dataDir);
  const settings = new SettingsRepository(database);
  const persistedMaxUploadMb = settings.get('FILES_MAX_UPLOAD_MB');
  if (persistedMaxUploadMb !== undefined) {
    const value = Number(persistedMaxUploadMb);
    if (Number.isSafeInteger(value) && value > 0) {
      config.filesMaxUploadMb = value;
    }
  }
  const users = new UserRepository(database);
  seedInitialUser(users, config.auth, logger);
  const jwt = new JwtService(loadOrCreateJwtSecret(config.dataDir));

  if (!isLoopbackHost(config.host) && users.count() === 0) {
    database.close();
    throw new Error('Direct non-loopback binding requires at least one user');
  }

  const http = new HttpServer({
    publicDir: config.publicDir,
    maxBodyBytes: config.maxBodyBytes,
    logger,
    tls: config.tls,
    ...(users.count() > 0 ? { auth: users, jwt } : {}),
  });

  const modules = new ModuleManager({
    config,
    http,
    events,
    logger,
  });

  // Core API endpoints
  http.addRoute('GET', '/api/health', (ctx) => {
    ctx.json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  http.addRoute('GET', '/api/system', async (ctx) => {
    const overview = await getSystemOverview();
    ctx.json(overview);
  });

  http.addRoute('GET', '/api/modules', async (ctx) => {
    const summaries = await modules.getSummaries();
    ctx.json({ modules: summaries });
  });

  const getHomeModuleId = (): string =>
    settings.get('HOME_MODULE_ID') ?? 'media-player';

  http.addRoute('GET', '/api/settings', (ctx) => {
    ctx.json({
      settings: {
        FILES_MAX_UPLOAD_MB: config.filesMaxUploadMb,
        HOME_MODULE_ID: getHomeModuleId(),
      },
    });
  });

  http.addRoute('PUT', '/api/settings', async (ctx) => {
    const body = ctx.body as
      { FILES_MAX_UPLOAD_MB?: unknown; HOME_MODULE_ID?: unknown } | undefined;
    if (!body || typeof body !== 'object') {
      ctx.error('Settings request body is required', 400);
      return;
    }

    if (body.FILES_MAX_UPLOAD_MB !== undefined) {
      const value = body.FILES_MAX_UPLOAD_MB;
      if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value <= 0
      ) {
        ctx.error('FILES_MAX_UPLOAD_MB must be a positive integer', 400);
        return;
      }
    }

    if (body.HOME_MODULE_ID !== undefined) {
      const value = body.HOME_MODULE_ID;
      if (typeof value !== 'string' || value.length === 0) {
        ctx.error('HOME_MODULE_ID must be a non-empty string', 400);
        return;
      }

      if (value !== getHomeModuleId()) {
        const summary = (await modules.getSummaries()).find(
          (module) => module.id === value,
        );
        if (!summary) {
          ctx.error(`Unknown home module "${value}"`, 400);
          return;
        }
        if (!summary.uiEntry) {
          ctx.error(`Module "${value}" does not provide a user interface`, 400);
          return;
        }
        if (summary.status !== 'running') {
          ctx.error(`Module "${value}" must be running to become Home`, 400);
          return;
        }
      }
    }

    if (body.FILES_MAX_UPLOAD_MB !== undefined) {
      const maxUploadMb = body.FILES_MAX_UPLOAD_MB as number;
      settings.set('FILES_MAX_UPLOAD_MB', String(maxUploadMb));
      config.filesMaxUploadMb = maxUploadMb;
      events.emit('settings:updated', {
        key: 'FILES_MAX_UPLOAD_MB',
        value: maxUploadMb,
      });
    }
    if (body.HOME_MODULE_ID !== undefined) {
      settings.set('HOME_MODULE_ID', body.HOME_MODULE_ID as string);
    }

    ctx.json({
      settings: {
        FILES_MAX_UPLOAD_MB: config.filesMaxUploadMb,
        HOME_MODULE_ID: getHomeModuleId(),
      },
    });
  });

  http.addRoute('POST', '/api/modules/:id/start', async (ctx) => {
    const id = ctx.params['id'] ?? '';
    if (!modules.hasModule(id)) {
      ctx.error(`Unknown module "${id}"`, 404);
      return;
    }
    const ok = await modules.startModule(id);
    ctx.json({ id, started: ok }, ok ? 200 : 500);
  });

  http.addRoute('POST', '/api/modules/:id/stop', async (ctx) => {
    const id = ctx.params['id'] ?? '';
    if (!modules.hasModule(id)) {
      ctx.error(`Unknown module "${id}"`, 404);
      return;
    }
    const ok = await modules.stopModule(id);
    ctx.json({ id, stopped: ok }, ok ? 200 : 500);
  });

  http.addRoute('POST', '/api/modules/:id/restart', async (ctx) => {
    const id = ctx.params['id'] ?? '';
    if (!modules.hasModule(id)) {
      ctx.error(`Unknown module "${id}"`, 404);
      return;
    }
    const ok = await modules.restartModule(id);
    ctx.json({ id, restarted: ok }, ok ? 200 : 500);
  });

  // Core modules ship with the app; external modules live in persistent storage.
  await modules.loadFromDirectory(config.modulesDir);
  await modules.loadInstalledFromDirectory(config.installedModulesDir);
  await modules.initAll();
  await modules.startAll();

  await http.listen(config.port, config.host);
  const protocol = config.tls ? 'https' : 'http';
  logger.info(
    `Medli Amp server listening on ${protocol}://${config.host}:${config.port}`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully...`);
    await modules.stopAll();
    await http.close();
    database.close();
    logger.info('Shutdown complete.');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err: unknown) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
