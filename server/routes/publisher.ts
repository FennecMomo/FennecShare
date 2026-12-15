import { publisherSchema } from '../publisher/schema.js';
import { managementServiceRouter } from '../services/routes.js';
import { createChunkRouter } from '../publisher/chunks.js';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import type { PublisherConfig } from '../config.js';
import { sendJson } from '../http.js';
import { authenticate, authorize, tokenLog, publicPolicy, type TokenRecord } from '../publisher/tokens.js';
import { metadata } from '../publisher/contract.js';
import { publishBundle } from '../publisher/bundle.js';
import { readCatalogFile } from '../../tools/lib/catalog-io.js';
import { findProject } from '../../shared/catalog.js';
import { PLATFORMS, type Platform, type StoredProject } from '../../shared/types.js';
import { createProject, type CreateProjectInput } from '../../tools/lib/create.js';
import { updateProjectMeta, rollbackProject, type ProjectMetaPatch } from '../../tools/lib/manage.js';
import { updateProjectWeb } from '../../tools/lib/web.js';
import { upsertProjectDownload } from '../../tools/lib/downloads.js';
import { updateProjectMedia, MAX_MEDIA_BYTES } from '../../tools/lib/media.js';
import { loadLimits } from '../../tools/lib/manifest.js';
import { isPublishError, PublishError } from '../../tools/lib/errors.js';

// Never expose on-disk paths, snapshots or token hashes to API clients.
function projectView(project: StoredProject) {
  const { lastFingerprint: _fingerprint, ...rest } = project;
  return { ...rest, downloads: project.downloads.map(({ storage: _storage, ...d }) => d) };
}
export function createPublisherRouter(config: PublisherConfig) {
  const router = express.Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/schema', (_req, res) => {
    res.setHeader('Link', '</help>; rel="help"');
    sendJson(res, 200, publisherSchema());
  });
  for (const [route, relative, mime] of [
    ['/skill', 'SKILL.md', 'text/markdown'],
    ['/client.mjs', 'scripts/upload.mjs', 'text/javascript'],
  ]) {
    router.get(route!, async (_req, res, next) => {
      try {
        const here = path.dirname(fileURLToPath(import.meta.url));
        let source: string | undefined;
        for (const root of [path.resolve(here, '../../..'), path.resolve(here, '../..')]) {
          try { source = await fs.readFile(path.join(root, 'docs/skills/fennec-share-upload', relative!), 'utf8'); break; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        if (source === undefined) throw new Error('Missing publisher skill');
        res.type(mime!).send(source);
      } catch (error) { next(error); }
    });
  }
  router.use(async (req, res, next) => {
    try {
      // Browser cookies never authorize publisher writes. Reject cross-origin browser access.
      if (req.headers.origin) {
        let host: string;
        try { host = new URL(req.headers.origin).host; } catch { host = ''; }
        if (host !== req.headers.host) { sendJson(res, 403, { error: { code: 'bad_origin', message: '不允许跨源请求' } }); return; }
      }
      const token = await authenticate(config.dataDir, req.get('authorization'));
      if (!token) { res.setHeader('WWW-Authenticate', 'Bearer'); sendJson(res, 401, { error: { code: 'unauthorized', message: '令牌缺失、无效、过期或已撤销' } }); return; }
      res.locals.publisher = token;
      res.on('finish', () => { void tokenLog(config.dataDir, { tokenId: token.id, actor: 'publisher', method: req.method, path: req.path, status: res.statusCode }).catch(() => {}); });
      next();
    } catch (error) { next(error); }
  });
  const slugOf = (req: Request): string | undefined => typeof req.params.slug === 'string' ? req.params.slug : undefined;
  const token = (res: Response) => res.locals.publisher as TokenRecord;
  type Handler = (req: Request, res: Response) => Promise<void>;
  const run = (scope: string, handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    try { authorize(token(res), scope, slugOf(req)); await handler(req, res); }
    catch (error) { next(error); }
  };
  // Permission checks precede binary body parsing. JSON is small and authenticated.
  router.get('/capabilities', (_req, res) => sendJson(res, 200, { token: publicPolicy(token(res)), schema: '/api/publisher/v1/schema' }));
  router.use('/services', managementServiceRouter(config, res=>token(res)));
  router.use('/uploads', createChunkRouter(config, res => ({owner:token(res).id,token:token(res)})));
  router.use(express.json({ limit: '256kb' }));
  router.get('/projects', run('read', async (_req, res) => {
    const catalog = await readCatalogFile(config.dataDir);
    sendJson(res, 200, { revision: catalog.revision, projects: catalog.projects.filter(p => (token(res).allProjects || token(res).projects.includes(p.slug))).map(projectView) });
  }));
  router.get('/projects/:slug', run('read', async (req, res) => {
    const catalog = await readCatalogFile(config.dataDir);
    const project = findProject(catalog, slugOf(req) ?? '');
    if (!project) throw new PublishError('project_not_found', '项目不存在');
    sendJson(res, 200, { revision: catalog.revision, project: projectView(project) });
  }));
  router.post('/projects', run('create', async (req, res) => {
    const body = metadata(req.body, true);
    authorize(token(res), 'create', body.slug as string, Object.keys(body).filter(k => k !== 'slug'));
    const result = await createProject(config, body as unknown as CreateProjectInput);
    sendJson(res, 201, { ...result, project: projectView(result.project) });
  }));
  router.patch('/projects/:slug', run('metadata', async (req, res) => {
    const body = metadata(req.body);
    authorize(token(res), 'metadata', slugOf(req), Object.keys(body));
    const result = await updateProjectMeta(config, slugOf(req) ?? '', body as ProjectMetaPatch);
    sendJson(res, 200, { ...result, project: projectView(result.project) });
  }));
  router.get('/projects/:slug/releases', run('read', async (req, res) => {
    sendJson(res, 200, await rollbackProject(config, { slug: slugOf(req) ?? '', listOnly: true }));
  }));
  const guard = (scope: string) => (req: Request, res: Response, next: NextFunction) => {
    try { authorize(token(res), scope, slugOf(req)); next(); } catch (error) { next(error); }
  };
  const raw = (limit: number) => express.raw({ type: () => true, limit });
  const binary = (req: Request): Buffer => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new PublishError('invalid_upload', '请求体必须是非空二进制文件');
    const expected = req.get('x-content-sha256');
    if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new PublishError('invalid_request', '必须提供 X-Content-SHA256（原文件 SHA-256）');
    if (createHash('sha256').update(req.body).digest('hex') !== expected) throw new PublishError('hash_mismatch', '文件哈希不匹配，未发布');
    return req.body;
  };
  const textHeader = (req: Request, name: string, max: number) => {
    const raw = req.get(name);
    let text: string;
    try { text = raw ? decodeURIComponent(raw) : ''; } catch { throw new PublishError('invalid_request', `${name} 编码不合法`); }
    if (!text.trim() || text.length > max) throw new PublishError('invalid_request', `${name} 必填或超长`);
    return text;
  };
  const boolHeader = (req: Request, name: string) => {
    const value = req.get(name);
    if (value !== undefined && value !== 'true' && value !== 'false') throw new PublishError('invalid_request', `${name} 必须是 true 或 false`);
    return value === 'true';
  };
  router.put('/projects/:slug/web', guard('web'), raw(loadLimits().maxZipBytes), run('web', async (req, res) => {
    const fileName = textHeader(req, 'x-file-name', 200);
    if (!/\.(zip|html?)$/i.test(fileName)) throw new PublishError('invalid_upload', '只接受原始 HTML 或 ZIP');
    if (req.query.entry !== undefined && typeof req.query.entry !== 'string') throw new PublishError('invalid_request', 'entry 必须是字符串');
    const result = await updateProjectWeb(config, slugOf(req) ?? '', { fileName, buffer: binary(req), crossOriginIsolation: boolHeader(req, 'x-cross-origin-isolation'), ...(typeof req.query.entry === 'string' ? { entry: req.query.entry } : {}) });
    sendJson(res, 200, result);
  }));
  router.put('/projects/:slug/downloads', guard('downloads'), raw(loadLimits().maxDownloadBytes), run('downloads', async (req, res) => {
    const platform = req.get('x-platform');
    if (!(PLATFORMS as readonly unknown[]).includes(platform)) throw new PublishError('invalid_request', 'X-Platform 必须是已支持的平台');
    const result = await upsertProjectDownload(config, slugOf(req) ?? '', { fileName: textHeader(req, 'x-file-name', 200), buffer: binary(req), platform: platform as Platform, version: textHeader(req, 'x-version', 40), isDefault: boolHeader(req, 'x-default') });
    sendJson(res, 200, result);
  }));
  for (const [method, route] of [['put', 'cover'], ['post', 'screenshots']] as const) {
    router[method](`/projects/:slug/${route}`, guard('media'), raw(MAX_MEDIA_BYTES), run('media', async (req, res) => {
      const upload = { buffer: binary(req), alt: textHeader(req, 'x-alt', 200) };
      const result = await updateProjectMedia(config, slugOf(req) ?? '', route === 'cover' ? { cover: upload } : { addScreenshots: [upload] });
      sendJson(res, 200, result);
    }));
  }
  router.post('/projects/:slug/releases', guard('releases'), raw(loadLimits().maxZipBytes), run('releases', async (req, res) => {
    if (req.query.dryRun !== undefined && req.query.dryRun !== 'true' && req.query.dryRun !== 'false') throw new PublishError('invalid_request', 'dryRun 必须是 true 或 false');
    sendJson(res, 200, await publishBundle(config, token(res), slugOf(req) ?? '', binary(req), req.query.dryRun === 'true'));
  }));
  router.use((_req, res) => sendJson(res, 404, { error: { code: 'not_found', message: '上传 API 路径或方法不存在' } }));
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isPublishError(error)) {
      const status = error.code === 'forbidden' ? 403 : error.code === 'project_not_found' ? 404 : error.code === 'revision_conflict' || error.code === 'lock_busy' ? 409 : 400;
      sendJson(res, status, { error: { code: error.code, message: error.code === 'lock_busy' ? '发布繁忙，请稍后重新检查项目状态' : error.message.split(config.dataDir).join('[data]') } });
    } else {
      const status = (error as { status?: number })?.status;
      sendJson(res, status === 413 ? 413 : status === 400 || error instanceof SyntaxError ? 400 : 500, { error: { code: status === 413 ? 'too_large' : status === 400 || error instanceof SyntaxError ? 'bad_request' : 'internal_error', message: '请求未完成，请检查输入或联系维护者；不要直接重试写操作' } });
    }
  });
  return router;
}
