import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { publisherSchema } from '../publisher/schema.js';
import { CATEGORIES, PLATFORMS } from '../../shared/types.js';
import { sendJson } from '../http.js';
interface HelpPage {
    url: string;
    markdownUrl: string;
    title: string;
    summary: string;
    file: string;
    sha256: string;
}
interface HelpManifest {
    formatVersion: number;
    product: string;
    version: string;
    apiVersion: number;
    buildId: string;
    builtAt: string;
    pages: HelpPage[];
}
interface HelpSnapshot {
    manifest: HelpManifest;
    bodies: Map<string, string>;
}
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
async function loadSnapshot(directory: string): Promise<HelpSnapshot> {
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')) as HelpManifest;
    if (manifest.formatVersion !== 1 || !Array.isArray(manifest.pages))
        throw new Error('Invalid help manifest');
    const bodies = new Map<string, string>();
    for (const page of manifest.pages) {
        if (!/^[a-z0-9][a-z0-9/-]*\.md$/.test(page.file))
            throw new Error('Invalid help file');
        const body = await fs.readFile(path.join(directory, page.file), 'utf8');
        if (hash(body) !== page.sha256)
            throw new Error('Help snapshot mismatch');
        bodies.set(page.url, body);
    }
    return { manifest, bodies };
}
/** Capture the built help bundle at process startup so rebuilding files cannot change a running process's docs. */
export function createHelpMiddleware(config: AppConfig) {
    const snapshot = loadSnapshot(path.resolve(config.webDistDir, '..', 'help')).catch(() => null);
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (req.path !== '/llms.txt' && req.path !== '/help' && req.path !== '/help.md' && !req.path.startsWith('/help/')) {
            next();
            return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.setHeader('Allow', 'GET, HEAD');
            sendJson(res, 405, { error: { code: 'method_not_allowed', message: '帮助页仅支持读取' } });
            return;
        }
        const loaded = await snapshot;
        if (!loaded) {
            sendJson(res, 503, { error: { code: 'help_unavailable', message: '帮助文档尚未构建，请运行 npm run build' } });
            return;
        }
        const { manifest, bodies } = loaded;
        const schema = publisherSchema();
        const metadata = { product: manifest.product, version: manifest.version, apiVersion: manifest.apiVersion, buildId: manifest.buildId, builtAt: manifest.builtAt };
        const byte = (n: number) => `${n} bytes (${Number((n / 1024 / 1024).toFixed(2))} MiB)`;
        const limits = [['单个下载文件', schema.limits.maxDownloadBytes], ['ZIP文件', schema.limits.maxZipBytes], ['ZIP解压总大小', schema.limits.maxUncompressedBytes], ['ZIP内单文件 / HTML入口', schema.limits.maxEntryBytes], ['CLI图片', schema.limits.maxImageBytes], ['后台/API封面截图', schema.limits.maxMediaBytes], ['上传分片', schema.chunkUploads.chunkBytes]] as const;
        const substitutions: Record<string, string> = {
            runtimeLimits: `| 限制 | 当前值 |\n| --- | --- |\n${limits.map(([key, value]) => `| ${key} | ${byte(value)} |`).join('\n')}\n| ZIP文件数 | ${schema.limits.maxFiles} |\n\n下载扩展名：${schema.limits.allowedDownloadExtensions.map(x => `\`${x}\``).join('、')}。`,
            scopes: schema.scopes.map(s => `\`${s}\``).join('、'),
            editableFields: Object.keys(schema.schemas.patch.properties).map(s => `\`${s}\``).join('、'),
            enums: `项目类型：${CATEGORIES.map(s => `\`${s}\``).join('、')}。\n\n平台：${PLATFORMS.map(s => `\`${s}\``).join('、')}。\n\n上传类型：${schema.chunkUploads.kinds.map(s => `\`${s}\``).join('、')}。`,
        };
        const stamp = `> 软件版本：${manifest.version} · API v${manifest.apiVersion}\n> 构建标识：${manifest.buildId}\n> 构建时间：${manifest.builtAt}\n> 本页描述响应请求的当前构建；其他环境请单独查询。`;
        const render = (url: string) => {
            const original = bodies.get(url);
            if (original === undefined)
                return null;
            const text = original.replace(/\{\{(runtimeLimits|scopes|editableFields|enums)\}\}/g, (_, key: string) => substitutions[key] ?? '');
            const [title, ...rest] = text.split('\n');
            return `${title}\n\n${stamp}\n${rest.join('\n')}\n---\n[帮助首页](/help) · [文档索引](/help/index.json) · [更新记录](/help/changelog)\n`;
        };
        const pages = manifest.pages.map(({ file: _file, sha256: _source, ...page }) => ({ ...page, sha256: hash(render(page.url)!) }));
        let route = req.path.replace(/\/+$/, '').replace(/\.md$/, '');
        if (route === '/help/index')
            route = '/help';
        let body: string;
        let type = 'text/markdown; charset=utf-8';
        const wantsJson = req.query.format === 'json' || (req.headers.accept ?? '').includes('application/json');
        if (route === '/help/index.json') {
            type = 'application/json; charset=utf-8';
            body = JSON.stringify({ ...metadata, overview: '/help', all: '/help/all', schema: '/help/schema.json', pages }, null, 2);
        }
        else if (route === '/help/schema.json') {
            type = 'application/json; charset=utf-8';
            body = JSON.stringify(schema, null, 2);
        }
        else if (route === '/llms.txt') {
            type = 'text/plain; charset=utf-8';
            body = `# Fennec Share\n\n> Current-instance documentation for AI clients. Version ${manifest.version}; build ${manifest.buildId}.\n\n- [Overview](/help): capabilities and task routing\n- [Machine index](/help/index.json): pages and build identity\n- [API schema](/help/schema.json): current fields, permissions and limits\n- [Complete manual](/help/all): all documentation\n- [Changes](/help/changelog): changes and compatibility\n\n${pages.map(p => `- [${p.title}](${p.url}): ${p.summary}`).join('\n')}\n`;
        }
        else if (route === '/help/all') {
            const text = `# Fennec Share 完整使用说明\n\n${stamp}\n\n` + manifest.pages.map(p => `\n---\n\n来源：${p.url}\n\n${render(p.url)}`).join('\n');
            if (wantsJson) {
                type = 'application/json; charset=utf-8';
                body = JSON.stringify({ ...metadata, url: '/help/all', contentType: 'text/markdown', content: text }, null, 2);
            }
            else
                body = text;
        }
        else {
            const text = render(route);
            if (text === null) {
                sendJson(res, 404, { error: { code: 'help_not_found', message: '帮助子页不存在，请查询 /help/index.json' } });
                return;
            }
            if (wantsJson) {
                type = 'application/json; charset=utf-8';
                body = JSON.stringify({ ...metadata, page: pages.find(p => p.url === route), contentType: 'text/markdown', content: text }, null, 2);
            }
            else
                body = text;
        }
        const etag = `"${hash(body)}"`;
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Vary', 'Accept');
        res.setHeader('ETag', etag);
        res.setHeader('Last-Modified', new Date(manifest.builtAt).toUTCString());
        res.setHeader('X-Fennec-Version', manifest.version);
        res.setHeader('X-Fennec-Build', manifest.buildId);
        res.setHeader('Link', '</help>; rel="help", </help/index.json>; rel="index"');
        if (req.headers['if-none-match']?.split(',').some(s => s.trim() === etag)) {
            res.statusCode = 304;
            res.end();
            return;
        }
        res.setHeader('Content-Length', Buffer.byteLength(body));
        res.statusCode = 200;
        res.end(req.method === 'HEAD' ? undefined : body);
    };
}
