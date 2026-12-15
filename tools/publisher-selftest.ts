import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createApp } from '../server/app.js';
import { createLogger } from '../server/logger.js';
import { issueToken, revokeToken, SCOPES, META_FIELDS } from '../server/publisher/tokens.js';
import { readCatalogFile } from './lib/catalog-io.js';
import { publishProject } from './lib/publish.js';
import { buildZip } from './lib/ziptest.js';

type TestData = {
  schemas: { create: { required: string[] } }; project: import('../shared/types.js').StoredProject;
  projects: import('../shared/types.js').StoredProject[]; entry: string; releaseId: string;
  download: import('../shared/types.js').PublicDownload; parts: string[]; status: string;
  history: unknown[]; screenshots: unknown[];
};
const fetch = (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args) as Promise<Omit<Response, 'json'> & { json(): Promise<TestData> }>;

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fennec-publisher-test-'));
const config = { dataDir: path.join(root, 'data'), publicBaseUrl: null, logLevel: 'error' };
const { app } = createApp({ config: { ...config, host: '127.0.0.1', port: 0, webDistDir: path.resolve('dist/web') }, logger: createLogger('error') });
const server = http.createServer(app);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const api = `${base}/api/publisher/v1`;
const policy = { name: 'temporary test', projects: ['api-check'], scopes: [...SCOPES], editableFields: [...META_FIELDS], expiresAt: new Date(Date.now() + 86400000).toISOString() };
const full = await issueToken(config.dataDir, policy);
const narrow = await issueToken(config.dataDir, { ...policy, scopes: ['read', 'metadata'], editableFields: ['summary'] });
const body = (value: unknown) => JSON.stringify(value);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const request = (route: string, method = 'GET', value?: unknown, credential = full.token) => fetch(`${api}${route}`, { method, headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' }, ...(value !== undefined ? { body: body(value) } : {}) });
const upload = (route: string, bytes: Buffer, headers: Record<string, string> = {}, method = 'PUT', credential = full.token) => fetch(`${api}${route}`, { method, headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': sha(bytes), ...headers }, body: new Uint8Array(bytes) });
let passed = 0, failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'error'}`); }
}
function child(script: string, args: string[], extra: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...extra }, windowsHide: true });
    let stdout = '', stderr = '';
    p.stdout.on('data', b => stdout += String(b)); p.stderr.on('data', b => stderr += String(b));
    p.on('error', reject); p.on('close', code => resolve({ code, stdout, stderr }));
  });
}
try {
  await check('Public contract, skill and client are available without credentials', async () => {
    const response = await fetch(`${api}/schema`); assert.equal(response.status, 200);
    const spec = await response.json(); assert.deepEqual(spec.schemas.create.required, ['slug', 'title', 'summary', 'categories']);
    assert.equal((await fetch(`${api}/skill`)).status, 200);
    assert.equal((await fetch(`${api}/client.mjs`)).status, 200);
  });
  await check('Authentication, project scope and capability redaction', async () => {
    assert.equal((await fetch(`${api}/projects`)).status, 401);
    assert.equal((await request('/projects', 'GET', undefined, 'invalid')).status, 401);
    assert.equal((await request('/projects/another')).status, 403);
    const capability = await (await request('/capabilities')).text();
    assert(!capability.includes(full.token) && !capability.includes(full.record.digest));
    assert.deepEqual(JSON.parse(capability).token.projects, ['api-check']);
  });
  await check('Create validates required fields, rejects unknown fields and defaults to draft', async () => {
    const input = { slug: 'api-check', title: 'Original title', summary: 'Original summary', categories: ['web'] };
    assert.equal((await request('/projects', 'POST', { ...input, summary: undefined })).status, 400);
    assert.equal((await request('/projects', 'POST', { ...input, arbitrary: 1 })).status, 400);
    assert.equal((await request('/projects', 'POST', { ...input, slug: 'other' })).status, 403);
    const created = await request('/projects', 'POST', input); assert.equal(created.status, 201);
    assert.equal((await created.json()).project.published, false);
    assert.equal((await request('/projects', 'POST', input)).status, 400);
  });
  await check('Metadata enforces field permissions/types and preserves omitted fields', async () => {
    assert.equal((await request('/projects/api-check', 'PATCH', { title: 'Wrong' }, narrow.token)).status, 403);
    assert.equal((await request('/projects/api-check', 'PATCH', { published: 'true' })).status, 400);
    assert.equal((await request('/projects/api-check', 'PATCH', { slug: 'renamed' })).status, 400);
    const response = await request('/projects/api-check', 'PATCH', { summary: 'Authorized summary' }, narrow.token);
    assert.equal(response.status, 200); assert.equal((await response.json()).project.title, 'Original title');
    assert.equal((await request('/projects/api-check', 'PATCH', {})).status, 400);
  });
  await check('Binary authentication precedes parsing; browser cookies and foreign Origin do not grant access', async () => {
    assert.equal((await upload('/projects/api-check/web', Buffer.from('x'), {}, 'PUT', narrow.token)).status, 403);
    assert.equal((await fetch(`${api}/projects`, { headers: { cookie: 'fennec_admin=irrelevant' } })).status, 401);
    assert.equal((await fetch(`${api}/projects`, { headers: { Authorization: `Bearer ${full.token}`, Origin: 'https://foreign.invalid' } })).status, 403);
  });
  await check('Web upload preserves original filename/bytes and rejects hash mismatches', async () => {
    const html = Buffer.from('<!doctype html><title>Unmodified fixture</title>');
    const headers = { 'X-File-Name': encodeURIComponent('原始试玩.html') };
    const before = (await readCatalogFile(config.dataDir)).revision;
    assert.equal((await upload('/projects/api-check/web', html, { ...headers, 'X-Content-SHA256': '0'.repeat(64) })).status, 400);
    assert.equal((await readCatalogFile(config.dataDir)).revision, before);
    assert.equal((await upload('/projects/api-check/web', html, { 'X-File-Name': encodeURIComponent(' unsafe.html ') })).status, 400);
    const response = await upload('/projects/api-check/web', html, headers); assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.entry, '原始试玩.html');
    const onDisk = path.join(config.dataDir, 'projects/api-check/releases', result.releaseId, 'web/原始试玩.html');
    assert.deepEqual(await fs.readFile(onDisk), html);
    await assert.rejects(fs.stat(path.join(path.dirname(onDisk), 'index.html')));
    const longName = `${'Long'.repeat(25)}.html`;
    const longer = await upload('/projects/api-check/web', html, { 'X-File-Name': longName });
    assert.equal(longer.status, 200); assert.equal((await longer.json()).entry, longName);
  });
  await check('Versioned downloads require metadata and preserve binary bytes', async () => {
    const bytes = Buffer.from('MZ-test-only-binary');
    assert.equal((await upload('/projects/api-check/downloads', bytes, { 'X-File-Name': 'Original-1.0.exe', 'X-Platform': 'invalid', 'X-Version': '1.0' })).status, 400);
    const response = await upload('/projects/api-check/downloads', bytes, { 'X-File-Name': 'Original-1.0.exe', 'X-Platform': 'windows', 'X-Version': '1.0' });
    assert.equal(response.status, 200); const result = await response.json(); assert.equal(result.download.sha256, sha(bytes));
    const project = (await (await request('/projects/api-check')).json()).project;
    assert.equal(project.displayVersion, null); assert.equal(project.published, false);
    assert.equal(project.downloads[0].storage, undefined);
  });
  const recipe = { displayVersion: '2.0', web: { directory: 'web', entry: '原版.html', crossOriginIsolation: true }, downloads: [{ path: 'downloads/Original-2.0.exe', fileName: 'Original-2.0.exe', platform: 'windows', version: '2.0' }] };
  const bundle = (data: unknown) => buildZip([{ name: 'release.json', content: body(data) }, { name: 'web/原版.html', content: '<!doctype html><title>Version 2</title>' }, { name: 'downloads/Original-2.0.exe', content: 'MZ-version-two' }]);
  await check('Atomic release dry-run leaves catalog unchanged; commit preserves metadata', async () => {
    assert.equal((await request('/projects/api-check', 'PATCH', { description: '' })).status, 200);
    const before = (await readCatalogFile(config.dataDir)).revision;
    let response = await upload('/projects/api-check/releases?dryRun=true', bundle(recipe), {}, 'POST'); assert.equal(response.status, 200);
    assert.equal((await readCatalogFile(config.dataDir)).revision, before);
    response = await upload('/projects/api-check/releases', bundle(recipe), {}, 'POST'); assert.equal(response.status, 200);
    const result = await response.json(); assert(result.parts.includes('web') && result.parts.includes('downloads'));
    const project = (await (await request('/projects/api-check')).json()).project;
    assert.equal(project.title, 'Original title'); assert.equal(project.summary, 'Authorized summary'); assert.equal(project.description, ''); assert.equal(project.displayVersion, '2.0');
    assert.equal(project.downloads.length, 2); assert(project.web); assert.equal(project.web.crossOriginIsolation, true);
    const files = await fs.readdir(path.join(config.dataDir, 'projects/api-check/releases', project.web.releaseId, 'web'));
    assert.deepEqual(files, ['原版.html']);
    const retry = await upload('/projects/api-check/releases', bundle(recipe), {}, 'POST');
    assert.equal((await retry.json()).status, 'unchanged');
  });
  await check('Unsafe bundle paths, renames, extra fields and insufficient content scopes are rejected atomically', async () => {
    const before = (await readCatalogFile(config.dataDir)).revision;
    const bad = [
      { web: { directory: '../outside', entry: 'index.html' } },
      { ...recipe, title: 'Should not change' },
      { downloads: [{ ...recipe.downloads[0], path: 'C:/Windows/win.ini' }] },
      { downloads: [{ ...recipe.downloads[0], fileName: 'renamed.exe' }] },
      { downloads: [{ ...recipe.downloads[0], path: '/etc/passwd' }] },
      { downloads: [{ ...recipe.downloads[0], version: '' }] },
    ];
    for (const r of bad) assert.equal((await upload('/projects/api-check/releases', bundle(r), {}, 'POST')).status, 400);
    assert.equal((await upload('/projects/api-check/releases', buildZip([{ name: 'missing.txt', content: 'x' }]), {}, 'POST')).status, 400);
    const limited = await issueToken(config.dataDir, { ...policy, scopes: ['releases'] });
    assert.equal((await upload('/projects/api-check/releases', bundle(recipe), {}, 'POST', limited.token)).status, 403);
    assert.equal((await readCatalogFile(config.dataDir)).revision, before);
  });
  await check('Actual public URLs appear only after authorized publishing; history and hashes remain available', async () => {
    assert.equal((await fetch(`${base}/play/api-check/`)).status, 404);
    assert.equal((await request('/projects/api-check', 'PATCH', { published: true })).status, 200);
    const page = await fetch(`${base}/play/api-check/`); assert.equal(page.status, 200);
    assert.equal(page.headers.get('cross-origin-embedder-policy'), 'require-corp');
    const download = await fetch(`${base}/download/api-check/Original-2.0.exe`);
    assert.equal(await download.text(), 'MZ-version-two');
    const history = await request('/projects/api-check/releases'); assert.equal(history.status, 200); assert((await history.json()).history.length > 0);
    const list = await (await request('/projects')).json(); assert.equal(list.projects.length, 1);
  });
  await check('Media requires truthful alt input and checks image signatures', async () => {
    const bytes = Buffer.from('not-an-image');
    assert.equal((await upload('/projects/api-check/cover', bytes)).status, 400);
    assert.equal((await upload('/projects/api-check/cover', bytes, { 'X-Alt': 'Actual%20empty%20view' })).status, 400);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7X8AAAAASUVORK5CYII=', 'base64');
    const response = await upload('/projects/api-check/screenshots', png, { 'X-Alt': encodeURIComponent('测试夹具的真实空白图') }, 'POST');
    assert.equal(response.status, 200); assert.equal((await response.json()).screenshots.length, 1);
  });
  await check('Revoked and expired tokens immediately stop authorizing requests', async () => {
    await revokeToken(config.dataDir, narrow.record.id);
    assert.equal((await request('/capabilities', 'GET', undefined, narrow.token)).status, 401);
    const expired = await issueToken(config.dataDir, { ...policy, expiresAt: new Date(Date.now() + 100).toISOString() });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal((await request('/capabilities', 'GET', undefined, expired.token)).status, 401);
    const stored = await fs.readFile(path.join(config.dataDir, 'admin/publisher-tokens.json'), 'utf8'); assert(stored.includes(full.record.digest));
  });
  await check('CLI issues/revokes without exposing secrets; portable client performs real API calls', async () => {
    const policyPath = path.join(root, 'policy.json'), out = path.join(root, 'credential.txt');
    await fs.writeFile(policyPath, body({ ...policy, projects: ['api-check', 'client-check'] }));
    const issued = await child('dist/tools/publisher-token.js', ['issue', '--policy', policyPath, '--out', out], { DATA_DIR: config.dataDir });
    assert.equal(issued.code, 0); const credential = (await fs.readFile(out, 'utf8')).trim(); assert(!issued.stdout.includes(credential));
    const env = { FENNEC_BASE_URL: base, FENNEC_TOKEN_FILE: out };
    const client = await child('docs/skills/fennec-share-upload/scripts/upload.mjs', ['get', '--slug', 'api-check'], env);
    assert.equal(client.code, 0); assert.equal(JSON.parse(client.stdout).project.slug, 'api-check'); assert(!client.stdout.includes(credential));
    const clientScript = 'docs/skills/fennec-share-upload/scripts/upload.mjs';
    const createPath = path.join(root, 'create.json');
    await fs.writeFile(createPath, body({ slug: 'client-check', title: 'Client test', summary: 'Client fixture', categories: ['web'] }));
    assert.equal((await child(clientScript, ['create', '--json', createPath], env)).code, 0);
    const patchPath = path.join(root, 'patch.json');
    await fs.writeFile(patchPath, body({ summary: 'Updated by client' }));
    assert.equal((await child(clientScript, ['patch', '--slug', 'client-check', '--json', patchPath], env)).code, 0);
    const htmlPath = path.join(root, 'Original client.html');
    await fs.writeFile(htmlPath, '<!doctype html><title>Client fixture</title>');
    assert.equal((await child(clientScript, ['web', '--slug', 'client-check', '--file', htmlPath, '--isolation', 'true'], env)).code, 0);
    const exePath = path.join(root, 'Original-1.0.exe');
    await fs.writeFile(exePath, 'MZ-client-fixture');
    assert.equal((await child(clientScript, ['download', '--slug', 'client-check', '--file', exePath, '--platform', 'windows', '--version', '1.0', '--default', 'true'], env)).code, 0);
    const zipPath = path.join(root, 'release.zip');
    await fs.writeFile(zipPath, bundle(recipe));
    assert.equal((await child(clientScript, ['release', '--slug', 'client-check', '--file', zipPath, '--dry-run', 'true'], env)).code, 0);
    assert.equal((await child(clientScript, ['release', '--slug', 'client-check', '--file', zipPath], env)).code, 0);
    assert.equal((await child(clientScript, ['history', '--slug', 'client-check'], env)).code, 0);
    const zipWebPath = path.join(root, 'web.zip');
    await fs.writeFile(zipWebPath, buildZip([{ name: '原始文件.html', content: '<!doctype html><title>Original</title>' }]));
    assert.equal((await child(clientScript, ['web', '--slug', 'client-check', '--file', zipWebPath, '--entry', '原始文件.html'], env)).code, 0);
    const clientProject = (await (await request('/projects/client-check', 'GET', undefined, credential)).json()).project;
    assert.equal(clientProject.summary, 'Updated by client');
    assert.equal(clientProject.web?.entry, '原始文件.html');
    const revoked = await child('dist/tools/publisher-token.js', ['revoke', '--id', JSON.parse(issued.stdout).id], { DATA_DIR: config.dataDir }); assert.equal(revoked.code, 0);
    const denied = await child('docs/skills/fennec-share-upload/scripts/upload.mjs', ['capabilities'], env); assert.equal(denied.code, 1);
    const unsafe = await child('docs/skills/fennec-share-upload/scripts/upload.mjs', ['capabilities'], { ...env, FENNEC_BASE_URL: 'http://example.com' }); assert.equal(unsafe.code, 1);
  });
  await check('Stale release snapshot is rejected under the write lock', async () => {
    const manifestPath = path.join(root, 'stale.json');
    await fs.writeFile(manifestPath, body({ slug: 'api-check', title: 'Stale title', summary: 'stale', categories: ['web'] }));
    await assert.rejects(publishProject(config, { manifestPath, expectedRevision: -1 }), (error: unknown) => (error as { code?: string }).code === 'revision_conflict');
    assert.equal((await (await request('/projects/api-check')).json()).project.title, 'Original title');
  });
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await fs.rm(root, { recursive: true, force: true });
}
console.log(`Publisher API: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
