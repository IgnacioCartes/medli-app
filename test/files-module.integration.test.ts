import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { EventBus } from '../src/core/modules/event-bus.js';
import { ModuleManager } from '../src/core/modules/module-manager.js';
import { HttpServer } from '../src/core/server/http.js';
import { JwtService } from '../src/core/auth/jwt.js';
import { UserRepository } from '../src/core/auth/user-repository.js';
import { initializeDatabase } from '../src/core/database/database.js';
import type { ModuleLogger, ServerConfig } from '../src/core/types.js';
import filesModule from '../src/modules/files/index.js';

const logger: ModuleLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

test(
  'an authenticated user can manage files only while the module is running',
  { timeout: 20_000 },
  async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'medli-files-test-'));
    const dataDir = path.join(rootDir, 'data');
    const publicDir = path.join(rootDir, 'public');
    const modulesDir = path.join(rootDir, 'modules');
    const installedModulesDir = path.join(rootDir, 'installed-modules');
    await Promise.all([
      fs.mkdir(publicDir, { recursive: true }),
      fs.mkdir(modulesDir, { recursive: true }),
      fs.mkdir(installedModulesDir, { recursive: true }),
    ]);

    const database = initializeDatabase(dataDir);
    const users = new UserRepository(database);
    users.create({ username: 'tester', password: 'correct horse battery staple' });

    const config: ServerConfig = {
      port: 0,
      host: '127.0.0.1',
      dataDir,
      modulesDir,
      installedModulesDir,
      publicDir,
      logLevel: 'error',
      maxBodyBytes: 64 * 1024,
      filesMaxUploadMb: 1,
      allowInsecureNetwork: false,
    };
    const events = new EventBus(logger);
    const http = new HttpServer({
      publicDir,
      maxBodyBytes: config.maxBodyBytes,
      logger,
      auth: users,
      jwt: new JwtService(Buffer.alloc(32, 7), 60),
    });
    const modules = new ModuleManager({ config, http, events, logger });
    modules.register(filesModule);
    await modules.initAll();

    const observedEvents: Array<{ event: string; payload: unknown }> = [];
    for (const event of [
      'files:folder-created',
      'files:uploaded',
      'files:renamed',
      'files:deleted',
    ]) {
      events.on(event, (payload) => {
        observedEvents.push({ event, payload });
      });
    }

    let listening = false;
    try {
      await http.listen(0, config.host);
      listening = true;
      const nodeServer = (
        http as unknown as {
          server: { address(): string | AddressInfo | null };
        }
      ).server;
      const address = nodeServer.address();
      assert.ok(address && typeof address !== 'string');
      const baseUrl = `http://${config.host}:${address.port}`;
      const filesUrl = `${baseUrl}/api/modules/files`;

      const unauthenticated = await fetch(filesUrl);
      assert.equal(unauthenticated.status, 401);
      assert.deepEqual(await readJson(unauthenticated), {
        error: 'Authentication required',
        status: 401,
      });

      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'tester',
          password: 'correct horse battery staple',
        }),
      });
      assert.equal(login.status, 200);
      const loginBody = await readJson(login);
      assert.equal(typeof loginBody.token, 'string');
      const authorization = `Bearer ${String(loginBody.token)}`;
      const authenticatedFetch = (
        url: string,
        init: RequestInit = {},
      ): Promise<Response> =>
        fetch(url, {
          ...init,
          headers: { ...init.headers, Authorization: authorization },
        });

      const beforeStart = await authenticatedFetch(filesUrl);
      assert.equal(beforeStart.status, 503);
      assert.match(String((await readJson(beforeStart)).error), /initialized/);

      assert.equal(await modules.startModule('files'), true);
      const runningSummary = (await modules.getSummaries())[0];
      assert.equal(runningSummary?.status, 'running');
      assert.equal(runningSummary?.health.status, 'healthy');

      const createFolder = await authenticatedFetch(`${filesUrl}/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Album', path: '' }),
      });
      assert.equal(createFolder.status, 201);
      assert.deepEqual(await readJson(createFolder), {
        folder: { name: 'Album', type: 'folder' },
      });

      const contents = Buffer.from('test audio contents');
      const upload = await authenticatedFetch(
        `${filesUrl}/upload?path=Album&name=track.txt`,
        { method: 'POST', body: contents },
      );
      assert.equal(upload.status, 201);
      const uploadBody = await readJson(upload);
      assert.deepEqual(uploadBody.file, {
        name: 'track.txt',
        type: 'file',
        size: contents.length,
        modifiedAt: (uploadBody.file as Record<string, unknown>).modifiedAt,
        mimeType: 'text/plain; charset=utf-8',
      });
      assert.equal(
        typeof (uploadBody.file as Record<string, unknown>).modifiedAt,
        'string',
      );

      const listing = await authenticatedFetch(`${filesUrl}?path=Album`);
      assert.equal(listing.status, 200);
      const listingBody = await readJson(listing);
      assert.equal(listingBody.count, 1);
      assert.equal(listingBody.totalBytes, contents.length);
      assert.deepEqual(
        (listingBody.entries as Array<Record<string, unknown>>).map(
          ({ name, type, size, mimeType }) => ({ name, type, size, mimeType }),
        ),
        [
          {
            name: 'track.txt',
            type: 'file',
            size: contents.length,
            mimeType: 'text/plain; charset=utf-8',
          },
        ],
      );

      const download = await authenticatedFetch(
        `${filesUrl}/download/track.txt?path=Album`,
      );
      assert.equal(download.status, 200);
      assert.equal(
        download.headers.get('content-disposition'),
        "attachment; filename*=UTF-8''track.txt",
      );
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), contents);

      const rename = await authenticatedFetch(
        `${filesUrl}/track.txt`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'renamed.txt', path: 'Album' }),
        },
      );
      assert.equal(rename.status, 200);
      assert.deepEqual(await readJson(rename), {
        file: { name: 'renamed.txt' },
      });

      const deleteFile = await authenticatedFetch(
        `${filesUrl}/renamed.txt?path=Album`,
        { method: 'DELETE' },
      );
      assert.equal(deleteFile.status, 200);
      assert.deepEqual(await readJson(deleteFile), { deleted: 'renamed.txt' });

      const deleteFolder = await authenticatedFetch(`${filesUrl}/Album`, {
        method: 'DELETE',
      });
      assert.equal(deleteFolder.status, 200);
      assert.deepEqual(await readJson(deleteFolder), { deleted: 'Album' });

      assert.deepEqual(
        observedEvents.map(({ event }) => event),
        [
          'files:folder-created',
          'files:uploaded',
          'files:renamed',
          'files:deleted',
          'files:deleted',
        ],
      );

      assert.equal(await modules.stopModule('files'), true);
      const stoppedSummary = (await modules.getSummaries())[0];
      assert.equal(stoppedSummary?.status, 'stopped');
      assert.deepEqual(stoppedSummary?.health, {
        status: 'stopped',
        message: 'Module is stopped',
      });

      const afterStop = await authenticatedFetch(filesUrl);
      assert.equal(afterStop.status, 503);
      assert.match(String((await readJson(afterStop)).error), /stopped/);

      assert.equal(await modules.startModule('files'), true);
      const afterRestart = await authenticatedFetch(filesUrl);
      assert.equal(afterRestart.status, 200);
      assert.equal((await readJson(afterRestart)).count, 0);
    } finally {
      await modules.stopAll();
      if (listening) await http.close();
      database.close();
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  },
);
