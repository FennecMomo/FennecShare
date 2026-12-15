import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { applyDelta } from '../lib/delta.js';
import { sha256File } from '../lib/hash.js';
import type { FeedbackInput, FeedbackView, UpdateManifest, UpdateArtifact } from '../../shared/services.js';
function endpoint(value: string, base?: string): URL { const u = new URL(value, base); if (u.username || u.password || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))))
    throw new Error('Use HTTPS (localhost HTTP is allowed)'); if (base && u.origin !== new URL(base).origin)
    throw new Error('Artifact origin differs from manifest'); return u; }
export async function downloadVerified(url: string, artifact: Pick<UpdateArtifact, 'size' | 'sha256'>, output: string, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size > 4 * 1024 ** 3 || !/^[a-f0-9]{64}$/.test(artifact.sha256))
        throw new Error('Invalid artifact metadata');
    await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
    try {
        if ((await fs.stat(output)).size === artifact.size && await sha256File(output) === artifact.sha256)
            return;
        throw new Error('Destination already exists');
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
    }
    const partial = `${output}.${artifact.sha256}.partial`;
    let offset = await fs.stat(partial).then(s => s.size).catch(() => 0);
    if (offset > artifact.size) {
        await fs.rm(partial, { force: true });
        offset = 0;
    }
    if (offset < artifact.size) {
        const r = await fetch(endpoint(url), { headers: offset ? { Range: `bytes=${offset}-` } : {}, redirect: 'error', signal });
        if (r.status === 200)
            offset = 0;
        else if (r.status === 206) {
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range') ?? '');
            if (!match || Number(match[1]) !== offset || Number(match[2]) !== artifact.size - 1 || Number(match[3]) !== artifact.size) {
                await r.body?.cancel();
                throw new Error('Invalid resume range');
            }
        }
        else
            throw new Error(`Artifact download failed: ${r.status}`);
        if (!r.body)
            throw new Error('Empty download body');
        let total = offset;
        await pipeline(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), new Transform({ transform(chunk, _, done) { total += chunk.length; if (total > artifact.size)
                done(new Error('Artifact too large'));
            else
                done(null, chunk); } }), createWriteStream(partial, { flags: offset ? 'a' : 'w' }));
    }
    if ((await fs.stat(partial)).size !== artifact.size || await sha256File(partial) !== artifact.sha256) {
        await fs.rm(partial, { force: true });
        throw new Error('Artifact size/hash mismatch');
    }
    await fs.rename(partial, output);
}
export async function fetchUpdate(manifestUrl: string, signal?: AbortSignal): Promise<UpdateManifest> { const r = await fetch(endpoint(manifestUrl), { redirect: 'error', signal }); if (!r.ok)
    throw new Error(`Manifest request failed: ${r.status}`); const m = await r.json() as UpdateManifest; if (m.schemaVersion !== 1 || !m.full || !Array.isArray(m.deltas) || typeof m.version !== 'string')
    throw new Error('Invalid update manifest'); endpoint(m.full.url, manifestUrl); for (const d of m.deltas)
    endpoint(d.url, manifestUrl); return m; }
/** Produces a verified NEW file; application shutdown, installer and restart belong to the host application. */
export async function prepareUpdate(options: {
    manifestUrl: string;
    project: string;
    platform: string;
    channel?: string;
    currentVersion?: string;
    baseFile?: string;
    output: string;
    signal?: AbortSignal;
}) {
    const { manifestUrl, output, signal } = options;
    const manifest = await fetchUpdate(manifestUrl, signal);
    if (manifest.project !== options.project || manifest.platform !== options.platform || manifest.channel !== (options.channel ?? 'stable'))
        throw new Error('Manifest target mismatch');
    if (options.baseFile && path.resolve(options.baseFile) === path.resolve(output))
        throw new Error('Output must differ from the running/base file');
    try {
        await fs.stat(output);
        if (await sha256File(output) === manifest.full.sha256)
            return { version: manifest.version, mode: 'cached', file: output };
        throw new Error('Output already exists');
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
    }
    const patch = manifest.deltas.find(d => d.algorithm === 'fad1' && d.fromVersion === options.currentVersion && d.size < manifest.full.size);
    if (patch && options.baseFile) {
        try {
            if (await sha256File(options.baseFile) === patch.baseSha256) {
                const patchFile = `${output}.${patch.sha256}.fad`;
                await downloadVerified(endpoint(patch.url, manifestUrl).href, patch, patchFile, signal);
                if (signal?.aborted)
                    throw new Error('Cancelled');
                await applyDelta(options.baseFile, patchFile, output, manifest.full.size, manifest.full.sha256, signal);
                return { version: manifest.version, mode: 'delta', file: output };
            }
        }
        catch (e) {
            if (signal?.aborted)
                throw e; /* A failed patch falls back to the verified full artifact. */
        }
    }
    await downloadVerified(endpoint(manifest.full.url, manifestUrl).href, manifest.full, output, signal);
    return { version: manifest.version, mode: 'full', file: output };
}
export interface FeedbackTicket {
    token: string;
    input: FeedbackInput;
}
export async function loadOrCreateFeedbackTicket(file: string, input: Omit<FeedbackInput, 'submissionId'>): Promise<FeedbackTicket> {
    try {
        const t = JSON.parse(await fs.readFile(file, 'utf8')) as FeedbackTicket;
        const { submissionId: _id, ...old } = t.input;
        if (JSON.stringify(old) !== JSON.stringify(input))
            throw new Error('Existing feedback ticket has different input');
        return t;
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
            throw e;
    }
    const ticket = { token: randomBytes(32).toString('base64url'), input: { ...input, submissionId: randomUUID() } };
    await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await fs.writeFile(file, JSON.stringify(ticket), { flag: 'wx', mode: 0o600 });
    return ticket;
}
async function feedbackRequest<T>(baseUrl: string, route: string, ticket: FeedbackTicket, init: RequestInit = {}): Promise<T> { const r = await fetch(endpoint(route, baseUrl), { ...init, redirect: 'error', headers: { 'X-Feedback-Token': ticket.token, ...init.headers } }); const data = await r.json() as {
    error?: {
        message?: string;
    };
}; if (!r.ok)
    throw new Error(data.error?.message ?? `Feedback request failed: ${r.status}`); return data as T; }
export async function submitFeedback(baseUrl: string, ticket: FeedbackTicket, attachments: string[] = []): Promise<FeedbackView> {
    if (attachments.length > 10)
        throw new Error('At most 10 attachments');
    const receipt = await feedbackRequest<FeedbackView>(baseUrl, '/api/feedback', ticket, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ticket.input) });
    for (const file of attachments) {
        if ((await fs.stat(file)).size > 25 * 1024 * 1024)
            throw new Error('Attachment exceeds 25 MiB');
        await feedbackRequest(baseUrl, `/api/feedback/${receipt.id}/attachments`, ticket, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(path.basename(file)) }, body: new Uint8Array(await fs.readFile(file)) });
    }
    return feedbackRequest(baseUrl, `/api/feedback/${receipt.id}`, ticket);
}
export const getFeedback = (base: string, id: string, ticket: FeedbackTicket) => feedbackRequest<FeedbackView>(base, `/api/feedback/${encodeURIComponent(id)}`, ticket);
export const closeFeedback = (base: string, id: string, ticket: FeedbackTicket) => feedbackRequest<FeedbackView>(base, `/api/feedback/${encodeURIComponent(id)}/close`, ticket, { method: 'POST' });
