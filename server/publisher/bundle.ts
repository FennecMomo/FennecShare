import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { PublisherConfig } from '../config.js';
import { findProject } from '../../shared/catalog.js';
import { sanitizeArchivePath, resolveWithin } from '../../shared/paths.js';
import { PLATFORMS } from '../../shared/types.js';
import { readCatalogFile } from '../../tools/lib/catalog-io.js';
import { loadLimits } from '../../tools/lib/manifest.js';
import { extractZipSafely } from '../../tools/lib/package.js';
import { publishProject } from '../../tools/lib/publish.js';
import { PublishError } from '../../tools/lib/errors.js';
import { authorize, type TokenRecord } from './tokens.js';
import { object, metadata } from './contract.js';

export async function publishBundle(config: PublisherConfig, token: TokenRecord, slug: string, bytes: Buffer | string, dryRun: boolean) {
  authorize(token, 'releases', slug);
  const work = path.join(config.dataDir, 'staging', `api-${randomBytes(12).toString('hex')}`);
  await fs.mkdir(work, { recursive: true });
  try {
    const zipPath = path.join(work, 'bundle.zip');
    if (typeof bytes === 'string') await fs.copyFile(bytes, zipPath);
    else await fs.writeFile(zipPath, bytes);
    const unpacked = path.join(work, 'contents');
    await extractZipSafely(zipPath, unpacked, loadLimits());
    const recipePath = path.join(unpacked, 'release.json');
    const recipeStat = await fs.stat(recipePath).catch(() => null);
    if (!recipeStat?.isFile()) throw new PublishError('invalid_request', 'ZIP 根目录必须包含 release.json');
    if (recipeStat.size > 256 * 1024) throw new PublishError('invalid_request', 'release.json 超过 256 KiB');
    let parsed: unknown;
    try { parsed = JSON.parse(await fs.readFile(recipePath, 'utf8')); }
    catch { throw new PublishError('invalid_request', 'ZIP 根目录必须包含有效的 release.json'); }
    const recipe = object(parsed, ['web', 'downloads', 'displayVersion'], 'release');
    if (!('web' in recipe) && !('downloads' in recipe)) throw new PublishError('invalid_request', '版本必须包含 web 或 downloads');
    const catalog = await readCatalogFile(config.dataDir);
    const project = findProject(catalog, slug);
    if (!project) throw new PublishError('project_not_found', '项目不存在');
    const manifest: Record<string, unknown> = {
      slug, title: project.title, summary: project.summary, description: project.description,
      categories: project.categories, tags: project.tags, displayVersion: project.displayVersion,
      sortOrder: project.sortOrder, demo: project.demo, published: project.published,
    };
    if ('displayVersion' in recipe) {
      authorize(token, 'metadata', slug, ['displayVersion']);
      metadata({ displayVersion: recipe.displayVersion });
      manifest.displayVersion = recipe.displayVersion;
    }
    const localPath = (v: unknown) => {
      if (typeof v !== 'string') throw new PublishError('invalid_request', '文件路径必须是 ZIP 内相对路径');
      const safe = sanitizeArchivePath(v);
      if (!safe.ok || !resolveWithin(unpacked, safe.path)) throw new PublishError('invalid_request', '路径必须位于 ZIP 内');
      return safe.path;
    };
    if ('web' in recipe) {
      authorize(token, 'web', slug);
      const web = object(recipe.web, ['directory', 'entry', 'spaFallback', 'crossOriginIsolation'], 'web');
      const directory = web.directory === '.' ? '.' : localPath(web.directory);
      const entry = localPath(web.entry);
      for (const key of ['spaFallback', 'crossOriginIsolation']) if (key in web && typeof web[key] !== 'boolean') throw new PublishError('invalid_request', `${key} 必须是布尔值`);
      manifest.web = { ...web, directory: path.resolve(unpacked, directory), entry };
    }
    if ('downloads' in recipe) {
      authorize(token, 'downloads', slug);
      if (!Array.isArray(recipe.downloads) || !recipe.downloads.length) throw new PublishError('invalid_request', 'downloads 必须是非空数组');
      manifest.downloads = recipe.downloads.map(item => {
        const d = object(item, ['path', 'fileName', 'platform', 'version', 'default'], 'download');
        if (typeof d.fileName !== 'string' || typeof d.version !== 'string' || !d.version.trim() || d.version.length > 40 || !(PLATFORMS as readonly unknown[]).includes(d.platform) || ('default' in d && typeof d.default !== 'boolean')) throw new PublishError('invalid_request', '下载项需要 fileName、platform、version 和正确类型');
        const relative = localPath(d.path);
        if (path.posix.basename(relative) !== d.fileName) throw new PublishError('invalid_request', 'fileName 必须保留原始文件名，与 path 末段一致');
        return { ...d, path: path.resolve(unpacked, relative) };
      });
    }
    const manifestPath = path.join(work, `.api-manifest-${randomBytes(6).toString('hex')}.json`);
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    return await publishProject(config, { manifestPath, dryRun, expectedRevision: catalog.revision, preserveProjectInfo: true });
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
