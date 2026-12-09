import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ModuleContext, ModuleDefinition } from '../../core/index.js';

interface SharedEntry {
  name: string;
  type: 'file' | 'folder';
  size: number;
  modifiedAt: string;
  mimeType?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
};

function getMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function sanitizeName(raw: string): string | null {
  const name = raw.trim().replace(/[\x00-\x1f\x7f]/g, '');
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.startsWith('.tmp-')
  ) {
    return null;
  }
  return name;
}

function normalizeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const parts = normalized.split('/');
  if (parts.some((part) => !sanitizeName(part))) return null;
  return parts.join('/');
}

function resolveSafePath(dataDir: string, relativePath: string): string | null {
  const normalized = normalizeRelativePath(relativePath);
  if (normalized === null) return null;
  const resolved = path.resolve(dataDir, normalized);
  if (resolved !== dataDir && !resolved.startsWith(`${dataDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

async function isInsideStorage(targetPath: string): Promise<boolean> {
  try {
    const [rootRealPath, targetRealPath] = await Promise.all([
      fs.realpath(storageDir),
      fs.realpath(targetPath),
    ]);
    return (
      targetRealPath === rootRealPath ||
      targetRealPath.startsWith(`${rootRealPath}${path.sep}`)
    );
  } catch {
    return false;
  }
}

async function listSharedEntries(directory: string): Promise<{
  entries: SharedEntry[];
  totalBytes: number;
}> {
  const directoryEntries = await fs.readdir(directory, { withFileTypes: true });
  const entries: SharedEntry[] = [];
  let totalBytes = 0;

  for (const entry of directoryEntries) {
    if (entry.name.startsWith('.tmp-') || entry.isSymbolicLink()) continue;
    if (!entry.isFile() && !entry.isDirectory()) continue;
    const fullPath = path.join(directory, entry.name);
    try {
      const stat = await fs.stat(fullPath);
      const isFile = entry.isFile();
      if (isFile) totalBytes += stat.size;
      entries.push({
        name: entry.name,
        type: isFile ? 'file' : 'folder',
        size: isFile ? stat.size : 0,
        modifiedAt: stat.mtime.toISOString(),
        ...(isFile ? { mimeType: getMimeType(entry.name) } : {}),
      });
    } catch {
      // Skip entries that disappeared mid-scan.
    }
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  return { entries, totalBytes };
}

async function scanStorage(directory: string): Promise<{
  fileCount: number;
  totalBytes: number;
}> {
  let fileCount = 0;
  let totalBytes = 0;
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.tmp-') || entry.isSymbolicLink()) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await scanStorage(fullPath);
      fileCount += nested.fileCount;
      totalBytes += nested.totalBytes;
    } else if (entry.isFile()) {
      const stat = await fs.stat(fullPath);
      fileCount++;
      totalBytes += stat.size;
    }
  }
  return { fileCount, totalBytes };
}

let storageDir = '';
let maxUploadBytes = 100 * 1024 * 1024;

const filesModule: ModuleDefinition = {
  id: 'files',
  name: 'File Share',
  version: '0.4.0',
  description:
    'Upload, organize, browse, download, rename, and delete shared files over the local network.',
  category: 'files',
  navLabel: 'Files',

  async init(ctx: ModuleContext): Promise<void> {
    storageDir = path.resolve(ctx.dataDir);
    maxUploadBytes = ctx.config.filesMaxUploadMb * 1024 * 1024;
    ctx.events.on<{ key: string; value: number }>(
      'settings:updated',
      (setting) => {
        if (setting.key === 'FILES_MAX_UPLOAD_MB') {
          maxUploadBytes = setting.value * 1024 * 1024;
        }
      },
    );
    await fs.mkdir(storageDir, { recursive: true });

    ctx.router.get('/', async (reqCtx) => {
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const directory =
        relativePath === null
          ? null
          : resolveSafePath(storageDir, relativePath);
      if (!directory || !(await isInsideStorage(directory))) {
        reqCtx.error('Folder not found', 404);
        return;
      }
      const stat = await fs.stat(directory).catch(() => null);
      if (!stat?.isDirectory()) {
        reqCtx.error('Folder not found', 404);
        return;
      }
      const { entries, totalBytes } = await listSharedEntries(directory);
      reqCtx.json({
        path: relativePath,
        entries,
        files: entries.filter((entry) => entry.type === 'file'),
        count: entries.length,
        totalBytes,
        maxUploadBytes,
      });
    });

    ctx.router.post('/folders', async (reqCtx) => {
      const body = reqCtx.body as
        { name?: unknown; path?: unknown } | undefined;
      const name = sanitizeName(
        typeof body?.name === 'string' ? body.name : '',
      );
      const relativePath = normalizeRelativePath(
        typeof body?.path === 'string' ? body.path : '',
      );
      if (!name || relativePath === null) {
        reqCtx.error('Missing or invalid folder name or path', 400);
        return;
      }
      const parent = resolveSafePath(storageDir, relativePath);
      if (!parent || !(await isInsideStorage(parent))) {
        reqCtx.error('Parent folder not found', 404);
        return;
      }
      const target = path.join(parent, name);
      try {
        await fs.mkdir(target);
        ctx.events.emit('files:folder-created', {
          name,
          path: relativePath,
        });
        ctx.logger.info(
          `Created folder "${path.posix.join(relativePath, name)}"`,
        );
        reqCtx.json({ folder: { name, type: 'folder' } }, 201);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          reqCtx.error('A file or folder with that name already exists', 409);
        } else {
          reqCtx.error('Failed to create folder', 500);
        }
      }
    });

    ctx.router.post(
      '/upload',
      async (reqCtx) => {
        const rawName =
          reqCtx.query.get('name') ??
          (typeof reqCtx.req.headers['x-file-name'] === 'string'
            ? reqCtx.req.headers['x-file-name']
            : '');
        const safeName = sanitizeName(rawName);
        const relativePath = normalizeRelativePath(
          reqCtx.query.get('path') ?? '',
        );
        if (!safeName || relativePath === null) {
          reqCtx.error('Missing or invalid file name or path', 400);
          return;
        }
        const directory = resolveSafePath(storageDir, relativePath);
        if (!directory || !(await isInsideStorage(directory))) {
          reqCtx.error('Upload folder not found', 404);
          return;
        }
        const targetPath = path.join(directory, safeName);
        const contentLengthHeader = reqCtx.req.headers['content-length'];
        if (contentLengthHeader) {
          const declaredSize = Number.parseInt(contentLengthHeader, 10);
          if (!Number.isNaN(declaredSize) && declaredSize > maxUploadBytes) {
            reqCtx.error(
              `File exceeds max upload size of ${Math.round(maxUploadBytes / (1024 * 1024))} MB`,
              413,
            );
            return;
          }
        }

        const tempPath = path.join(directory, `.tmp-${crypto.randomUUID()}`);
        await new Promise<void>((resolve) => {
          const writeStream = fsSync.createWriteStream(tempPath);
          let bytesReceived = 0;
          let finished = false;
          const cleanupAndRespond = async (
            status: number,
            message: string,
          ): Promise<void> => {
            if (finished) return;
            finished = true;
            reqCtx.req.unpipe(writeStream);
            writeStream.destroy();
            await fs.unlink(tempPath).catch(() => undefined);
            if (!reqCtx.res.headersSent) reqCtx.error(message, status);
            resolve();
          };

          reqCtx.req.on('data', (chunk: Buffer) => {
            bytesReceived += chunk.length;
            if (bytesReceived > maxUploadBytes) {
              reqCtx.req.destroy();
              void cleanupAndRespond(
                413,
                `File exceeds max upload size of ${Math.round(maxUploadBytes / (1024 * 1024))} MB`,
              );
            }
          });
          reqCtx.req.on('aborted', () => {
            void cleanupAndRespond(400, 'Upload aborted by client');
          });
          reqCtx.req.on('error', (err) => {
            void cleanupAndRespond(500, `Upload stream error: ${err.message}`);
          });
          writeStream.on('error', (err) => {
            void cleanupAndRespond(500, `Failed to write file: ${err.message}`);
          });
          writeStream.on('finish', () => {
            if (finished) return;
            finished = true;
            void (async () => {
              try {
                await fs.rename(tempPath, targetPath);
                const stat = await fs.stat(targetPath);
                const entry: SharedEntry = {
                  name: safeName,
                  type: 'file',
                  size: stat.size,
                  modifiedAt: stat.mtime.toISOString(),
                  mimeType: getMimeType(safeName),
                };
                ctx.events.emit('files:uploaded', {
                  ...entry,
                  path: relativePath,
                });
                ctx.logger.info(
                  `Uploaded "${path.posix.join(relativePath, safeName)}" (${stat.size} bytes)`,
                );
                reqCtx.json({ file: entry }, 201);
              } catch (err: unknown) {
                await fs.unlink(tempPath).catch(() => undefined);
                reqCtx.error(
                  err instanceof Error ? err.message : 'Failed to save file',
                  500,
                );
              }
              resolve();
            })();
          });
          reqCtx.req.pipe(writeStream);
        });
      },
      { rawBody: true },
    );

    ctx.router.get('/download/:name', async (reqCtx) => {
      const name = sanitizeName(reqCtx.params['name'] ?? '');
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const directory =
        relativePath === null
          ? null
          : resolveSafePath(storageDir, relativePath);
      const targetPath = name && directory ? path.join(directory, name) : null;
      if (!targetPath || !(await isInsideStorage(targetPath))) {
        reqCtx.error('File not found', 404);
        return;
      }
      const stat = await fs.stat(targetPath).catch(() => null);
      if (!stat?.isFile()) {
        reqCtx.error('File not found', 404);
        return;
      }
      const inline = reqCtx.query.get('inline') === '1';
      reqCtx.res.writeHead(200, {
        'Content-Type': getMimeType(name!),
        'Content-Length': stat.size,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name!)}`,
        'Cache-Control': 'no-store',
      });
      await new Promise<void>((resolve) => {
        const readStream = fsSync.createReadStream(targetPath);
        readStream.on('error', () => {
          if (!reqCtx.res.writableEnded) reqCtx.res.destroy();
          resolve();
        });
        reqCtx.res.on('close', resolve);
        readStream.on('end', resolve);
        readStream.pipe(reqCtx.res);
      });
    });

    ctx.router.patch('/:name', async (reqCtx) => {
      const currentName = sanitizeName(reqCtx.params['name'] ?? '');
      const body = reqCtx.body as
        { name?: unknown; path?: unknown } | undefined;
      const newName = sanitizeName(
        typeof body?.name === 'string' ? body.name : '',
      );
      const relativePath = normalizeRelativePath(
        typeof body?.path === 'string' ? body.path : '',
      );
      const directory =
        relativePath === null
          ? null
          : resolveSafePath(storageDir, relativePath);
      if (!currentName || !newName || relativePath === null || !directory) {
        reqCtx.error('Missing or invalid file name or path', 400);
        return;
      }
      if (!(await isInsideStorage(directory))) {
        reqCtx.error('Folder not found', 404);
        return;
      }

      const sourcePath = path.join(directory, currentName);
      const targetPath = path.join(directory, newName);
      const sourceStat = await fs.stat(sourcePath).catch(() => null);
      if (!sourceStat?.isFile() || !(await isInsideStorage(sourcePath))) {
        reqCtx.error('File not found', 404);
        return;
      }
      if (currentName === newName) {
        reqCtx.json({ file: { name: newName } });
        return;
      }
      if (await fs.stat(targetPath).catch(() => null)) {
        reqCtx.error('A file or folder with that name already exists', 409);
        return;
      }

      try {
        await fs.rename(sourcePath, targetPath);
        ctx.events.emit('files:renamed', {
          oldName: currentName,
          name: newName,
          path: relativePath,
        });
        ctx.logger.info(
          `Renamed "${path.posix.join(relativePath, currentName)}" to "${path.posix.join(relativePath, newName)}"`,
        );
        reqCtx.json({ file: { name: newName } });
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          reqCtx.error('A file or folder with that name already exists', 409);
        } else {
          reqCtx.error('Failed to rename file', 500);
        }
      }
    });

    ctx.router.delete('/:name', async (reqCtx) => {
      const name = sanitizeName(reqCtx.params['name'] ?? '');
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const directory =
        relativePath === null
          ? null
          : resolveSafePath(storageDir, relativePath);
      const targetPath = name && directory ? path.join(directory, name) : null;
      if (!targetPath || !(await isInsideStorage(targetPath))) {
        reqCtx.error('File or folder not found', 404);
        return;
      }
      try {
        const stat = await fs.stat(targetPath);
        if (stat.isDirectory()) await fs.rmdir(targetPath);
        else await fs.unlink(targetPath);
        ctx.events.emit('files:deleted', {
          name,
          path: relativePath,
          type: stat.isDirectory() ? 'folder' : 'file',
        });
        ctx.logger.info(
          `Deleted \"${path.posix.join(relativePath ?? '', name!)}\"`,
        );
        reqCtx.json({ deleted: name });
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') {
          reqCtx.error('Folder must be empty before it can be deleted', 409);
        } else {
          reqCtx.error('File or folder not found', 404);
        }
      }
    });

    ctx.logger.info(`File Share initialized at ${storageDir}`);
  },

  async health() {
    if (!storageDir) {
      return {
        status: 'degraded',
        message: 'Storage directory not initialized',
      };
    }
    try {
      const { fileCount, totalBytes } = await scanStorage(storageDir);
      return {
        status: 'healthy',
        details: { fileCount, totalBytes },
      };
    } catch (err: unknown) {
      return {
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to access storage directory',
      };
    }
  },
};

export default filesModule;
