import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PublisherConfig } from '../config.js';
import type { UpdateRelease, UpdateManifest } from '../../shared/services.js';
import { PLATFORMS } from '../../shared/types.js';
import { isSafeFileName } from '../../shared/paths.js';
import { acquireDataLock } from '../../tools/lib/lock.js';
import { sha256File } from '../../tools/lib/hash.js';
import { generateDelta, applyDelta } from '../../tools/lib/delta.js';
import { PublishError } from '../../tools/lib/errors.js';
import { projectExists, serviceDirectory, serviceConfig, readJson, writeJson } from './feedback.js';
export interface StoredUpdate extends UpdateRelease {
    state: 'building' | 'ready' | 'failed';
    hidden: boolean;
    fullPath: string;
    patchPath?: string;
    error?: string;
}
const running = new Set<string>();
const indexFile = (c: PublisherConfig, slug: string) => path.join(serviceDirectory(c, slug), 'updates.json');
export const readUpdates = (c: PublisherConfig, slug: string) => readJson<StoredUpdate[]>(indexFile(c, slug), []);
export function updateView(r: StoredUpdate) { const { fullPath: _full, patchPath: _patch, ...view } = r; return { ...view, state: r.state === 'building' && !running.has(r.id) ? 'interrupted' : r.state }; }
export function updateManifest(r: StoredUpdate): UpdateManifest { const { schemaVersion, project, platform, channel, version, notes, publishedAt, full, deltas } = r; return { schemaVersion, project, platform, channel, version, notes, publishedAt, full, deltas }; }
export async function publishUpdate(config: PublisherConfig, slug: string, input: {
    filePath: string;
    fileName: string;
    version: string;
    platform: string;
    channel?: string;
    notes?: string;
}) {
    if (!isSafeFileName(input.fileName) || typeof input.version !== 'string' || !input.version.trim() || input.version.length > 40 || !(PLATFORMS as readonly string[]).includes(input.platform))
        throw new PublishError('invalid_request', '需要原文件名、版本和平台');
    const channel = input.channel ?? 'stable';
    if (!/^[a-z0-9-]{1,32}$/.test(channel) || typeof input.notes !== 'undefined' && (typeof input.notes !== 'string' || input.notes.length > 20000))
        throw new PublishError('invalid_request', '渠道或更新说明不合法');
    const size = (await fs.stat(input.filePath)).size;
    if (size <= 0)
        throw new PublishError('invalid_request', '安装包不能为空');
    const hash = await sha256File(input.filePath);
    const lock = await acquireDataLock(config.dataDir, 'publish update');
    let record: StoredUpdate;
    let previous: StoredUpdate | undefined;
    try {
        await projectExists(config, slug);
        const records = await readUpdates(config, slug);
        const duplicate = records.find(r => r.platform === input.platform && r.channel === channel && r.version === input.version.trim());
        if (duplicate) {
            if (duplicate.full.sha256 !== hash)
                throw new PublishError('revision_conflict', '同平台、渠道和版本已发布其他内容，请更换版本号');
            return updateView(duplicate);
        }
        previous = records.filter(r => r.platform === input.platform && r.channel === channel && r.state === 'ready' && !r.hidden).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
        const id = randomUUID();
        const dir = path.join(serviceDirectory(config, slug), 'releases', id);
        await fs.mkdir(path.join(dir, 'full'), { recursive: true });
        const fullPath = path.join(dir, 'full', input.fileName);
        await fs.copyFile(input.filePath, fullPath);
        record = { schemaVersion: 1, id, project: slug, platform: input.platform, channel, version: input.version.trim(), notes: input.notes ?? '', publishedAt: new Date().toISOString(), full: { fileName: input.fileName, size, sha256: hash, url: `/api/updates/${slug}/releases/${id}/full` }, deltas: [], deltaStatus: previous ? 'building' : 'first-release', state: 'building', hidden: false, fullPath: path.relative(config.dataDir, fullPath) };
        await writeJson(indexFile(config, slug), [...records, record]);
        running.add(id);
    }
    finally {
        await lock.release();
    }
    void build(record!, previous).catch(() => { }).finally(() => running.delete(record!.id));
    return updateView(record!);
    async function build(r: StoredUpdate, base: StoredUpdate | undefined) {
        const fullPath = path.join(config.dataDir, r.fullPath);
        const derived = path.join(path.dirname(fullPath), '..', 'derived');
        const patch = path.join(derived, 'update.fad');
        const rebuilt = path.join(derived, 'verified.tmp');
        try {
            await fs.mkdir(derived, { recursive: true });
            if (await sha256File(fullPath) !== r.full.sha256)
                throw new Error('Source changed');
            if (base) {
                try {
                    const basePath = path.join(config.dataDir, base.fullPath);
                    if (await sha256File(basePath) !== base.full.sha256)
                        throw new Error('Base changed');
                    await generateDelta(basePath, fullPath, patch);
                    const bytes = (await fs.stat(patch)).size;
                    if (bytes < r.full.size * (await serviceConfig(config, slug)).maxPatchRatio) {
                        await applyDelta(basePath, patch, rebuilt, r.full.size, r.full.sha256);
                        r.patchPath = path.relative(config.dataDir, patch);
                        r.deltas = [{ algorithm: 'fad1', fromVersion: base.version, baseSha256: base.full.sha256, fileName: `${base.version}-to-${r.version}.fad`, size: bytes, sha256: await sha256File(patch), url: `/api/updates/${slug}/releases/${r.id}/delta` }];
                        r.deltaStatus = 'ready';
                    }
                    else {
                        r.deltaStatus = 'full-only-ratio';
                        await fs.rm(patch, { force: true });
                    }
                }
                catch {
                    r.deltaStatus = 'full-only-generation-failed';
                    r.deltas = [];
                    await fs.rm(patch, { force: true });
                }
            }
            r.state = 'ready';
        }
        catch {
            r.state = 'failed';
            r.error = '完整包校验失败，未切换更新清单';
        }
        finally {
            await fs.rm(rebuilt, { force: true });
        }
        const finishLock = await acquireDataLock(config.dataDir, 'finish update');
        try {
            const records = await readUpdates(config, slug);
            await writeJson(indexFile(config, slug), records.map(old => old.id === r.id ? { ...r, hidden: old.hidden } : old));
        }
        finally {
            await finishLock.release();
        }
    }
}
export async function setUpdateVisibility(config: PublisherConfig, slug: string, id: string, hidden: boolean) {
    if (typeof hidden !== 'boolean')
        throw new PublishError('invalid_request', 'hidden必须是布尔值');
    const lock = await acquireDataLock(config.dataDir, 'update visibility');
    try {
        const records = await readUpdates(config, slug);
        const record = records.find(r => r.id === id);
        if (!record)
            throw new PublishError('project_not_found', '版本不存在');
        record.hidden = hidden;
        await writeJson(indexFile(config, slug), records);
    }
    finally {
        await lock.release();
    }
}
