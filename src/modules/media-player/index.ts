import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ModuleContext, ModuleDefinition } from '../../core/index.js';

interface MediaItem {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
  mimeType: string;
  mediaType: 'audio' | 'video';
}

interface MediaFolder {
  name: string;
  path: string;
  parentPath: string;
  coverPath: string | null;
  itemCount: number;
  audioCount: number;
  videoCount: number;
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const PREFERRED_COVER_NAMES = [
  'cover',
  'folder',
  'front',
  'poster',
  'album',
  'thumbnail',
];

const MEDIA_MIME_TYPES: Record<string, string> = {
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.weba': 'audio/webm',
  '.m4v': 'video/mp4',
  '.mp4': 'video/mp4',
  '.ogv': 'video/ogg',
  '.webm': 'video/webm',
};

let filesDir = '';

function normalizeRelativePath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const parts = normalized.split('/');
  if (
    parts.some(
      (part) =>
        !part || part === '.' || part === '..' || /[\x00-\x1f\x7f]/.test(part),
    )
  ) {
    return null;
  }
  return parts.join('/');
}

function resolveSafePath(relativePath: string): string | null {
  const normalized = normalizeRelativePath(relativePath);
  if (normalized === null) return null;
  const resolved = path.resolve(filesDir, normalized);
  return resolved === filesDir || resolved.startsWith(`${filesDir}${path.sep}`)
    ? resolved
    : null;
}

async function isInsideFiles(targetPath: string): Promise<boolean> {
  try {
    const [root, target] = await Promise.all([
      fs.realpath(filesDir),
      fs.realpath(targetPath),
    ]);
    return target === root || target.startsWith(`${root}${path.sep}`);
  } catch {
    return false;
  }
}

function getMediaMimeType(filename: string): string | null {
  return MEDIA_MIME_TYPES[path.extname(filename).toLowerCase()] ?? null;
}

function getImageMimeType(filename: string): string | null {
  return IMAGE_MIME_TYPES[path.extname(filename).toLowerCase()] ?? null;
}

function selectCoverFilename(filenames: string[]): string | null {
  return (
    filenames.sort((a, b) => {
      const aName = path.basename(a, path.extname(a)).toLowerCase();
      const bName = path.basename(b, path.extname(b)).toLowerCase();
      const aPriority = PREFERRED_COVER_NAMES.indexOf(aName);
      const bPriority = PREFERRED_COVER_NAMES.indexOf(bName);
      const normalizedAPriority =
        aPriority < 0 ? Number.MAX_SAFE_INTEGER : aPriority;
      const normalizedBPriority =
        bPriority < 0 ? Number.MAX_SAFE_INTEGER : bPriority;
      if (normalizedAPriority !== normalizedBPriority) {
        return normalizedAPriority - normalizedBPriority;
      }
      return a.localeCompare(b, undefined, {
        sensitivity: 'base',
        numeric: true,
      });
    })[0] ?? null
  );
}

async function scanMediaFolders(
  directory: string,
  relativePath = '',
): Promise<MediaFolder[]> {
  const entries = await fs
    .readdir(directory, { withFileTypes: true })
    .catch(() => null);
  if (!entries) return [];

  let audioCount = 0;
  let videoCount = 0;
  const imageFilenames: string[] = [];
  const childDirectories: Array<{ name: string; path: string }> = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.tmp-') || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      childDirectories.push({
        name: entry.name,
        path: path.join(directory, entry.name),
      });
      continue;
    }
    if (!entry.isFile()) continue;
    if (getImageMimeType(entry.name)) imageFilenames.push(entry.name);
    const mimeType = getMediaMimeType(entry.name);
    if (!mimeType) continue;
    if (mimeType.startsWith('video/')) videoCount++;
    else audioCount++;
  }

  const folders: MediaFolder[] = [];
  const itemCount = audioCount + videoCount;
  if (itemCount > 0) {
    const separatorIndex = relativePath.lastIndexOf('/');
    const coverFilename = selectCoverFilename(imageFilenames);
    folders.push({
      name: relativePath
        ? relativePath.slice(separatorIndex + 1)
        : 'File Share root',
      path: relativePath,
      parentPath:
        separatorIndex >= 0 ? relativePath.slice(0, separatorIndex) : '',
      coverPath: coverFilename
        ? relativePath
          ? `${relativePath}/${coverFilename}`
          : coverFilename
        : null,
      itemCount,
      audioCount,
      videoCount,
    });
  }

  childDirectories.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  for (const child of childDirectories) {
    const childRelativePath = relativePath
      ? `${relativePath}/${child.name}`
      : child.name;
    folders.push(...(await scanMediaFolders(child.path, childRelativePath)));
  }

  return folders;
}

function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (!startText && !endText) return null;

  let start: number;
  let end: number;
  if (!startText) {
    const suffixLength = Number.parseInt(endText, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number.parseInt(startText, 10);
    end = endText ? Number.parseInt(endText, 10) : size - 1;
  }

  if (start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

const mediaPlayerModule: ModuleDefinition = {
  id: 'media-player',
  name: 'Media Player',
  version: '0.2.0',
  description: 'Browse and play audio and video uploaded through File Share.',
  category: 'apps',
  navLabel: 'Media',

  async init(ctx: ModuleContext): Promise<void> {
    filesDir = path.resolve(ctx.config.dataDir, 'modules', 'files');
    await fs.mkdir(filesDir, { recursive: true });

    ctx.router.get('/library', async (reqCtx) => {
      const folders = await scanMediaFolders(filesDir);
      folders.sort((a, b) => {
        const nameComparison = a.name.localeCompare(b.name, undefined, {
          sensitivity: 'base',
          numeric: true,
        });
        if (nameComparison !== 0) return nameComparison;
        return a.path.localeCompare(b.path, undefined, {
          sensitivity: 'base',
          numeric: true,
        });
      });
      reqCtx.json({ folders });
    });

    ctx.router.get('/', async (reqCtx) => {
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const directory =
        relativePath === null ? null : resolveSafePath(relativePath);
      if (!directory || !(await isInsideFiles(directory))) {
        reqCtx.error('Folder not found', 404);
        return;
      }

      const stat = await fs.stat(directory).catch(() => null);
      if (!stat?.isDirectory()) {
        reqCtx.error('Folder not found', 404);
        return;
      }

      const entries = await fs.readdir(directory, { withFileTypes: true });
      const folders: string[] = [];
      const imageFilenames: string[] = [];
      const tracks: MediaItem[] = [];
      for (const entry of entries) {
        if (entry.name.startsWith('.tmp-') || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          folders.push(entry.name);
          continue;
        }
        if (!entry.isFile()) continue;
        if (getImageMimeType(entry.name)) imageFilenames.push(entry.name);
        const mimeType = getMediaMimeType(entry.name);
        if (!mimeType) continue;
        const fullPath = path.join(directory, entry.name);
        const fileStat = await fs.stat(fullPath).catch(() => null);
        if (!fileStat?.isFile()) continue;
        tracks.push({
          name: entry.name,
          path: relativePath ? `${relativePath}/${entry.name}` : entry.name,
          size: fileStat.size,
          modifiedAt: fileStat.mtime.toISOString(),
          mimeType,
          mediaType: mimeType.startsWith('video/') ? 'video' : 'audio',
        });
      }

      folders.sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' }),
      );
      tracks.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {
          sensitivity: 'base',
          numeric: true,
        }),
      );
      const coverFilename = selectCoverFilename(imageFilenames);
      const coverPath = coverFilename
        ? relativePath
          ? `${relativePath}/${coverFilename}`
          : coverFilename
        : null;
      reqCtx.json({ path: relativePath, folders, tracks, coverPath });
    });

    ctx.router.get('/cover', async (reqCtx) => {
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const targetPath =
        relativePath === null ? null : resolveSafePath(relativePath);
      const mimeType = relativePath ? getImageMimeType(relativePath) : null;
      if (!targetPath || !mimeType || !(await isInsideFiles(targetPath))) {
        reqCtx.error('Cover image not found', 404);
        return;
      }

      const stat = await fs.stat(targetPath).catch(() => null);
      if (!stat?.isFile()) {
        reqCtx.error('Cover image not found', 404);
        return;
      }

      reqCtx.res.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Length': stat.size,
        'Content-Type': mimeType,
        'X-Content-Type-Options': 'nosniff',
      });

      await new Promise<void>((resolve) => {
        const stream = fsSync.createReadStream(targetPath);
        stream.on('error', () => {
          if (!reqCtx.res.writableEnded) reqCtx.res.destroy();
          resolve();
        });
        stream.on('end', resolve);
        reqCtx.res.on('close', resolve);
        stream.pipe(reqCtx.res);
      });
    });

    ctx.router.get('/stream', async (reqCtx) => {
      const relativePath = normalizeRelativePath(
        reqCtx.query.get('path') ?? '',
      );
      const targetPath =
        relativePath === null ? null : resolveSafePath(relativePath);
      const mimeType = relativePath ? getMediaMimeType(relativePath) : null;
      if (!targetPath || !mimeType || !(await isInsideFiles(targetPath))) {
        reqCtx.error('Media file not found', 404);
        return;
      }

      const stat = await fs.stat(targetPath).catch(() => null);
      if (!stat?.isFile()) {
        reqCtx.error('Media file not found', 404);
        return;
      }

      const rangeHeader = reqCtx.req.headers.range;
      const range = rangeHeader ? parseRange(rangeHeader, stat.size) : null;
      if (rangeHeader && !range) {
        reqCtx.res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        reqCtx.res.end();
        return;
      }

      const start = range?.start ?? 0;
      const end = range?.end ?? stat.size - 1;
      reqCtx.res.writeHead(range ? 206 : 200, {
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Content-Length': end - start + 1,
        'Content-Type': mimeType,
        ...(range
          ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` }
          : {}),
      });

      await new Promise<void>((resolve) => {
        const stream = fsSync.createReadStream(targetPath, { start, end });
        stream.on('error', () => {
          if (!reqCtx.res.writableEnded) reqCtx.res.destroy();
          resolve();
        });
        stream.on('end', resolve);
        reqCtx.res.on('close', resolve);
        stream.pipe(reqCtx.res);
      });
    });

    ctx.logger.info(`Media library initialized from ${filesDir}`);
  },

  async health() {
    try {
      await fs.access(filesDir);
      return { status: 'healthy', details: { source: filesDir } };
    } catch {
      return {
        status: 'degraded',
        message: 'File Share storage is unavailable',
      };
    }
  },
};

export default mediaPlayerModule;
