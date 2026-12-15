import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PublisherConfig } from '../config.js';
import { streamFile, contentDispositionAttachment } from '../http.js';
import { resolveWithin } from '../../shared/paths.js';
import { PublishError } from '../../tools/lib/errors.js';
import { submitFeedback, readFeedback, changeFeedback, attachFeedback, feedbackDirectory, listFeedback, serviceConfig, setServiceConfig, projectExists } from './feedback.js';
import { readUpdates, updateView, updateManifest, publishUpdate, setUpdateVisibility } from './updates.js';
import type { TokenRecord } from '../publisher/tokens.js';
import { authorize } from '../publisher/tokens.js';
export const route = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => { try {
    await fn(req, res);
}
catch (e) {
    next(e);
} };
const slug = (req: Request) => String(req.params.slug ?? '');
export function publicServiceRouter(config: PublisherConfig) {
    const router = express.Router();
    router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
    router.get('/integration/client.mjs', route(async (req, res) => { const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'); const candidates = [path.join(root, 'integration/client.mjs'), path.resolve(process.cwd(), 'dist/integration/client.mjs')]; let client = candidates[0]; for (const p of candidates)
        if (await fs.stat(p).then(s => s.isFile()).catch(() => false)) {
            client = p;
            break;
        } await streamFile(req, res, client, { contentType: 'text/javascript', cacheControl: 'no-cache', allowRange: false }); }));
    router.get('/projects/:slug/services', route(async (req, res) => { await projectExists(config, slug(req), true); const settings = await serviceConfig(config, slug(req)); const releases = (await readUpdates(config, slug(req))).filter(r => r.state === 'ready' && !r.hidden).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)); res.json({ acceptsFeedback: settings.acceptsFeedback, releases: releases.map(r => ({ ...updateManifest(r), id: r.id, deltaStatus: r.deltaStatus })) }); }));
    router.get('/updates/:slug/:platform/:channel/latest.json', route(async (req, res) => { await projectExists(config, slug(req), true); const release = (await readUpdates(config, slug(req))).filter(r => r.platform === req.params.platform && r.channel === req.params.channel && r.state === 'ready' && !r.hidden).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0]; if (!release)
        throw new PublishError('project_not_found', '该平台/渠道暂无更新'); res.json(updateManifest(release)); }));
    router.get('/updates/:slug/releases/:id/:part', route(async (req, res) => {
        await projectExists(config, slug(req), true);
        const r = (await readUpdates(config, slug(req))).find(r => r.id === req.params.id && r.state === 'ready');
        if (!r)
            throw new PublishError('project_not_found', '版本不存在');
        const artifact = req.params.part === 'full' ? r.full : req.params.part === 'delta' ? r.deltas[0] : undefined;
        const stored = req.params.part === 'full' ? r.fullPath : req.params.part === 'delta' ? r.patchPath : undefined;
        const file = stored ? resolveWithin(config.dataDir, stored) : null;
        if (!file || !artifact)
            throw new PublishError('project_not_found', '更新产物不存在');
        await streamFile(req, res, file, { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable', allowRange: true, extraHeaders: { 'Content-Disposition': contentDispositionAttachment(artifact.fileName) } });
    }));
    router.post('/feedback', express.json({ limit: '64kb' }), route(async (req, res) => { const result = await submitFeedback(config, req.body, req.get('x-feedback-token')); res.status(result.created ? 201 : 200).json(result.feedback); }));
    router.get('/feedback/:id', route(async (req, res) => { res.json(await readFeedback(config, String(req.params.id), req.get('x-feedback-token'))); }));
    router.post('/feedback/:id/close', route(async (req, res) => { res.json(await changeFeedback(config, String(req.params.id), { status: 'UserClosed' }, req.get('x-feedback-token'))); }));
    router.post('/feedback/:id/attachments', express.raw({ type: () => true, limit: 25 * 1024 * 1024 }), route(async (req, res) => { let fileName: string; try {
        fileName = decodeURIComponent(req.get('x-file-name') ?? '');
    }
    catch {
        throw new PublishError('invalid_request', '文件名编码错误');
    } if (!Buffer.isBuffer(req.body))
        throw new PublishError('invalid_request', '需要附件二进制数据'); res.json(await attachFeedback(config, String(req.params.id), req.get('x-feedback-token'), fileName, req.body)); }));
    router.use(serviceError);
    return router;
}
export function managementServiceRouter(config: PublisherConfig, getToken?: (res: Response) => TokenRecord) {
    const router = express.Router();
    router.use(express.json({ limit: '64kb' }));
    router.use((req, res, next) => { try {
        if (getToken) {
            const scope = req.path.startsWith('/feedback') ? 'feedback' : 'updates';
            const token = getToken(res);
            authorize(token, scope);
            res.locals.serviceToken = token;
        }
        next();
    }
    catch (e) {
        next(e);
    } });
    const check = (res: Response, project: string, scope: string) => { if (getToken)
        authorize(getToken(res), scope, project); };
    router.get('/projects/:slug/services', route(async (req, res) => { check(res, slug(req), 'updates'); await projectExists(config, slug(req)); res.json({ config: await serviceConfig(config, slug(req)), releases: (await readUpdates(config, slug(req))).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).map(updateView) }); }));
    router.patch('/projects/:slug/services', route(async (req, res) => { check(res, slug(req), 'updates'); await setServiceConfig(config, slug(req), req.body); res.json({ ok: true }); }));
    router.post('/projects/:slug/updates', route(async (req, res) => {
        check(res, slug(req), 'updates');
        const project = await projectExists(config, slug(req));
        const download = project.downloads.find(d => d.id === req.body?.downloadId);
        if (!download)
            throw new PublishError('invalid_request', '请选择现有下载文件');
        const filePath = resolveWithin(config.dataDir, download.storage);
        if (!filePath)
            throw new PublishError('invalid_request', '文件记录错误');
        res.status(202).json(await publishUpdate(config, slug(req), { filePath, fileName: download.fileName, version: download.version ?? '', platform: download.platform, channel: req.body.channel, notes: req.body.notes }));
    }));
    router.patch('/projects/:slug/updates/:id', route(async (req, res) => { check(res, slug(req), 'updates'); await setUpdateVisibility(config, slug(req), String(req.params.id), req.body?.hidden); res.json({ ok: true }); }));
    router.get('/feedback', route(async (req, res) => {
        let records = await listFeedback(config);
        if (getToken) {
            const t = getToken(res);
            records = records.filter(f => t.allProjects || t.projects.includes(f.slug));
        }
        if (req.query.slug)
            records = records.filter(f => f.slug === req.query.slug);
        if (req.query.status && req.query.status !== 'all')
            records = records.filter(f => f.status === req.query.status);
        if (req.query.category)
            records = records.filter(f => f.category === req.query.category);
        if (typeof req.query.query === 'string') {
            const q = req.query.query.toLowerCase().slice(0, 200);
            records = records.filter(f => `${f.title}\n${f.body}`.toLowerCase().includes(q));
        }
        const page = Math.max(1, Number(req.query.page) || 1), pageSize = 20;
        res.json({ items: records.slice((page - 1) * pageSize, page * pageSize), total: records.length, page, pageSize });
    }));
    router.get('/feedback/:id', route(async (req, res) => { const record = await readFeedback(config, String(req.params.id), undefined, true); check(res, record.slug, 'feedback'); res.json(record); }));
    router.patch('/feedback/:id', route(async (req, res) => { const record = await readFeedback(config, String(req.params.id), undefined, true); check(res, record.slug, 'feedback'); res.json(await changeFeedback(config, record.id, req.body, undefined, true)); }));
    router.get('/feedback/:id/attachments/:attachment', route(async (req, res) => { const record = await readFeedback(config, String(req.params.id), undefined, true); check(res, record.slug, 'feedback'); const a = record.attachments.find(a => a.id === req.params.attachment); if (!a)
        throw new PublishError('project_not_found', '附件不存在'); await streamFile(req, res, path.join(feedbackDirectory(config, record.id), a.id), { contentType: 'application/octet-stream', cacheControl: 'no-store', allowRange: true, extraHeaders: { 'Content-Disposition': contentDispositionAttachment(a.fileName) } }); }));
    router.use(serviceError);
    return router;
}
export function serviceError(error: unknown, _req: Request, res: Response, next: NextFunction) {
    if (!error)
        return next();
    const status = (error as {
        status?: number;
    })?.status;
    const code = error instanceof PublishError ? error.code : status === 413 ? 'too_large' : 'service_error';
    res.status(code === 'forbidden' ? 403 : code === 'project_not_found' ? 404 : code === 'revision_conflict' ? 409 : code === 'too_large' ? 413 : code === 'service_error' ? 500 : 400).json({ error: { code, message: error instanceof PublishError ? error.message : '请求未完成，请先查询状态再决定是否重试' } });
}
