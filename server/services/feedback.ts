import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { PublisherConfig } from '../config.js';
import { readCatalogFile } from '../../tools/lib/catalog-io.js';
import { acquireDataLock } from '../../tools/lib/lock.js';
import { PublishError } from '../../tools/lib/errors.js';
import { isValidSlug } from '../../shared/catalog.js';
import { isSafeFileName } from '../../shared/paths.js';
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, type FeedbackView, type FeedbackInput, type FeedbackStatus, type ServiceConfig } from '../../shared/services.js';
export const serviceDirectory = (config: PublisherConfig, slug: string) => { if (!isValidSlug(slug))
    throw new PublishError('invalid_request', '项目标识不合法'); return path.join(config.dataDir, 'services', slug); };
export async function readJson<T>(file: string, fallback: T): Promise<T> { try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
}
catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
        return fallback;
    throw e;
} }
export async function writeJson(file: string, value: unknown) { await fs.mkdir(path.dirname(file), { recursive: true }); const tmp = `${file}.${randomUUID()}.tmp`; try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(tmp, file);
}
finally {
    await fs.rm(tmp, { force: true });
} }
export async function projectExists(config: PublisherConfig, slug: string, published = false) { const project = (await readCatalogFile(config.dataDir)).projects.find(p => p.slug === slug && (!published || p.published)); if (!project)
    throw new PublishError('project_not_found', '项目不存在或未公开'); return project; }
export async function serviceConfig(config: PublisherConfig, slug: string): Promise<ServiceConfig> { return readJson(path.join(serviceDirectory(config, slug), 'config.json'), { acceptsFeedback: true, maxPatchRatio: 0.6 }); }
export async function setServiceConfig(config: PublisherConfig, slug: string, value: ServiceConfig) {
    if (typeof value.acceptsFeedback !== 'boolean' || !Number.isFinite(value.maxPatchRatio) || value.maxPatchRatio <= 0 || value.maxPatchRatio > 1)
        throw new PublishError('invalid_request', '反馈开关和补丁比例不合法');
    const lock = await acquireDataLock(config.dataDir, 'service settings');
    try {
        await projectExists(config, slug);
        await writeJson(path.join(serviceDirectory(config, slug), 'config.json'), { acceptsFeedback: value.acceptsFeedback, maxPatchRatio: value.maxPatchRatio });
    }
    finally {
        await lock.release();
    }
}
interface StoredFeedback extends FeedbackView {
    tokenHash: string;
    fingerprint: string;
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export function feedbackDirectory(config: PublisherConfig, id: string) { if (!/^[a-f0-9-]{36}$/.test(id))
    throw new PublishError('invalid_request', '反馈编号不合法'); return path.join(config.dataDir, 'feedback', id); }
function tokenHash(token: string | undefined) { if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new PublishError('invalid_request', '需要单条反馈的 X-Feedback-Token'); return digest(token); }
function field(value: unknown, limit: number, required = false): string { if (value === undefined && !required)
    return ''; if (typeof value !== 'string' || value.length > limit || (required && !value.trim()))
    throw new PublishError('invalid_request', '反馈字段类型或长度不合法'); return value.trim(); }
function publicFeedback(record: StoredFeedback): FeedbackView { const { tokenHash: _token, fingerprint: _fingerprint, ...view } = record; return view; }
export async function submitFeedback(config: PublisherConfig, input: unknown, token: string | undefined) {
    const raw = input as Partial<FeedbackInput>;
    const hash = tokenHash(token);
    if (!raw || !isValidSlug(raw.slug) || !/^[a-f0-9-]{36}$/.test(raw.submissionId ?? '') || !(FEEDBACK_CATEGORIES as readonly unknown[]).includes(raw.category))
        throw new PublishError('invalid_request', '项目、submissionId或分类不合法');
    const data: FeedbackInput = { slug: raw.slug!, submissionId: raw.submissionId!, category: raw.category!, title: field(raw.title, 120, true), body: field(raw.body, 10000, true), reporterName: field(raw.reporterName, 80), appVersion: field(raw.appVersion, 40), osDescription: field(raw.osDescription, 200) };
    // Stable UUID derived from project + submission, allowing retries without a second submission.
    const hex = digest(`${data.slug}/${data.submissionId}`).slice(0, 32);
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const lock = await acquireDataLock(config.dataDir, 'feedback submit');
    try {
        const file = path.join(feedbackDirectory(config, id), 'record.json');
        const old = await readJson<StoredFeedback | null>(file, null);
        if (old) {
            if (old.tokenHash !== hash)
                throw new PublishError('project_not_found', '反馈不存在');
            if (old.fingerprint !== digest(JSON.stringify(data)))
                throw new PublishError('revision_conflict', '同一提交编号的内容已改变');
            return { created: false, feedback: publicFeedback(old) };
        }
        await projectExists(config, data.slug, true);
        if (!(await serviceConfig(config, data.slug)).acceptsFeedback)
            throw new PublishError('forbidden', '该项目已暂停接收反馈');
        const now = new Date().toISOString();
        const record: StoredFeedback = { ...data, id, tokenHash: hash, fingerprint: digest(JSON.stringify(data)), status: 'PendingReview', reply: '', rejectionReason: '', createdAt: now, updatedAt: now, attachments: [] };
        await writeJson(file, record);
        return { created: true, feedback: publicFeedback(record) };
    }
    finally {
        await lock.release();
    }
}
export async function readFeedback(config: PublisherConfig, id: string, token?: string, admin = false): Promise<FeedbackView> {
    const record = await readJson<StoredFeedback | null>(path.join(feedbackDirectory(config, id), 'record.json'), null);
    if (!record || (!admin && record.tokenHash !== tokenHash(token)))
        throw new PublishError('project_not_found', '反馈不存在');
    return publicFeedback(record);
}
export async function changeFeedback(config: PublisherConfig, id: string, patch: {
    status?: unknown;
    reply?: unknown;
    rejectionReason?: unknown;
}, token?: string, admin = false) {
    const lock = await acquireDataLock(config.dataDir, 'feedback status');
    try {
        await readFeedback(config, id, token, admin);
        const file = path.join(feedbackDirectory(config, id), 'record.json');
        const record = (await readJson<StoredFeedback | null>(file, null))!;
        const status = patch.status ?? record.status;
        if (!(FEEDBACK_STATUSES as readonly unknown[]).includes(status) || (admin ? status === 'UserClosed' : status !== 'UserClosed'))
            throw new PublishError('invalid_request', '不支持的反馈状态');
        if (['Completed', 'UserClosed'].includes(record.status) && record.status !== status)
            throw new PublishError('revision_conflict', '反馈已经结束');
        record.status = status as FeedbackStatus;
        if (admin) {
            record.reply = patch.reply === undefined ? record.reply : field(patch.reply, 10000);
            record.rejectionReason = patch.rejectionReason === undefined ? record.rejectionReason : field(patch.rejectionReason, 1000);
            if (status === 'Rejected' && !record.rejectionReason)
                throw new PublishError('invalid_request', '拒绝时请说明原因');
        }
        record.updatedAt = new Date().toISOString();
        await writeJson(file, record);
        return publicFeedback(record);
    }
    finally {
        await lock.release();
    }
}
export async function listFeedback(config: PublisherConfig) { const dirs = await fs.readdir(path.join(config.dataDir, 'feedback')).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT')
    return []; throw e; }); const rows = await Promise.all(dirs.filter(d => /^[a-f0-9-]{36}$/.test(d)).map(d => readJson<StoredFeedback | null>(path.join(feedbackDirectory(config, d), 'record.json'), null))); const records = rows.filter((r): r is StoredFeedback => r !== null).map(publicFeedback); return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
export const ATTACHMENT_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.txt', '.log', '.json', '.md', '.csv', '.zip', '.pdf', '.gz', '.tgz', '.docx', '.xlsx'];
export async function attachFeedback(config: PublisherConfig, id: string, token: string | undefined, fileName: string, bytes: Buffer) {
    if (!isSafeFileName(fileName) || !ATTACHMENT_EXTENSIONS.includes(path.extname(fileName).toLowerCase()) || !bytes.length || bytes.length > 25 * 1024 * 1024)
        throw new PublishError('invalid_request', '附件类型或大小不合法（最大25 MiB）');
    const lock = await acquireDataLock(config.dataDir, 'feedback attachment');
    try {
        await readFeedback(config, id, token);
        const file = path.join(feedbackDirectory(config, id), 'record.json');
        const record = (await readJson<StoredFeedback | null>(file, null))!;
        const sha256 = digest(bytes);
        const old = record.attachments.find(a => a.fileName === fileName && a.sha256 === sha256);
        if (old)
            return old;
        if (!['PendingReview', 'Accepted'].includes(record.status))
            throw new PublishError('revision_conflict', '反馈已结束，不能添加附件');
        if (record.attachments.length >= 10 || record.attachments.reduce((n, a) => n + a.size, 0) + bytes.length > 50 * 1024 * 1024)
            throw new PublishError('invalid_request', '每条反馈最多10个附件、合计50 MiB');
        const attachment = { id: randomUUID(), fileName, size: bytes.length, sha256 };
        const dest = path.join(feedbackDirectory(config, id), attachment.id);
        await fs.writeFile(dest, bytes, { mode: 0o600 });
        record.attachments.push(attachment);
        record.updatedAt = new Date().toISOString();
        await writeJson(file, record);
        return attachment;
    }
    finally {
        await lock.release();
    }
}
