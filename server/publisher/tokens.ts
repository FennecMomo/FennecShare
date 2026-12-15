import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { isValidSlug } from '../../shared/catalog.js';
import { acquireDataLock } from '../../tools/lib/lock.js';
import { PublishError } from '../../tools/lib/errors.js';

export const SCOPES = ['read', 'create', 'metadata', 'web', 'downloads', 'media', 'releases', 'updates', 'feedback'] as const;
export const META_FIELDS = ['title', 'summary', 'description', 'categories', 'tags', 'displayVersion', 'sortOrder', 'demo', 'published'] as const;
export interface TokenPolicy {
  name: string;
  allProjects?: boolean;
  projects: string[];
  scopes: string[];
  editableFields: string[];
  expiresAt: string;
}
export interface TokenRecord extends TokenPolicy { id: string; digest: string; secret?: string; createdAt: string; revokedAt: string | null }
const tokenPath = (dataDir: string) => path.join(dataDir, 'admin', 'publisher-tokens.json');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function validatePolicy(value: unknown, allowExpired = false): TokenPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublishError('invalid_policy', '令牌策略必须是对象');
  const p = value as Record<string, unknown>;
  if (Object.keys(p).some(k => !['name', 'projects', 'scopes', 'editableFields', 'expiresAt', 'allProjects'].includes(k))) throw new PublishError('invalid_policy', '令牌策略包含未知字段');
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
  if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > 120 ||
      (p.allProjects !== undefined && typeof p.allProjects !== 'boolean') || !strings(p.projects) || (p.allProjects !== true && !p.projects.length) || !p.projects.every(isValidSlug) ||
      !strings(p.scopes) || !p.scopes.length || !p.scopes.every(s => (SCOPES as readonly string[]).includes(s)) ||
      !strings(p.editableFields) || !p.editableFields.every(s => (META_FIELDS as readonly string[]).includes(s)) ||
      typeof p.expiresAt !== 'string' || !Number.isFinite(Date.parse(p.expiresAt)) || (!allowExpired && Date.parse(p.expiresAt) <= Date.now())) {
    throw new PublishError('invalid_policy', '必须提供 name、明确的 projects、scopes、editableFields 和未来的 expiresAt');
  }
  return { allProjects: p.allProjects === true, name: p.name, projects: [...new Set(p.projects)], scopes: [...new Set(p.scopes)], editableFields: [...new Set(p.editableFields)], expiresAt: new Date(p.expiresAt).toISOString() };
}
export async function readTokens(dataDir: string): Promise<TokenRecord[]> {
  try { return JSON.parse(await fs.readFile(tokenPath(dataDir), 'utf8')) as TokenRecord[]; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
async function save(dataDir: string, records: TokenRecord[]): Promise<void> {
  const target = tokenPath(dataDir);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temp, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temp, target);
  } finally { await fs.rm(temp, { force: true }); }
}
export async function issueToken(dataDir: string, input: unknown): Promise<{ token: string; record: TokenRecord }> {
  const policy = validatePolicy(input);
  const id = randomBytes(8).toString('hex');
  const token = `fsp_${id}_${randomBytes(32).toString('hex')}`;
  const record: TokenRecord = { ...policy, id, secret: token, digest: hash(token), createdAt: new Date().toISOString(), revokedAt: null };
  const lock = await acquireDataLock(dataDir, 'publisher token issue');
  try { await save(dataDir, [...await readTokens(dataDir), record]); }
  finally { await lock.release(); }
  return { token, record };
}
export async function revokeToken(dataDir: string, id: string): Promise<void> {
  const lock = await acquireDataLock(dataDir, 'publisher token revoke');
  try {
    const records = await readTokens(dataDir);
    const record = records.find(r => r.id === id);
    if (!record) throw new PublishError('invalid_request', '令牌不存在');
    record.revokedAt = new Date().toISOString();
    await save(dataDir, records);
  } finally { await lock.release(); }
}
export async function authenticate(dataDir: string, authorization: string | undefined): Promise<TokenRecord | null> {
  if (!authorization || !/^Bearer fsp_[a-f0-9]{16}_[a-f0-9]{64}$/.test(authorization)) return null;
  const token = authorization.slice(7);
  const digest = Buffer.from(hash(token), 'hex');
  const record = (await readTokens(dataDir)).find(r => r.id === token.split('_')[1]);
  if (!record || record.revokedAt || Date.parse(record.expiresAt) <= Date.now()) return null;
  const expected = Buffer.from(record.digest, 'hex');
  return expected.length === digest.length && timingSafeEqual(expected, digest) ? record : null;
}
export function publicPolicy(record: TokenRecord): Omit<TokenRecord, 'digest' | 'secret'> {
  const { digest: _digest, secret: _secret, ...safe } = record;
  return safe;
}
export function authorize(record: TokenRecord, scope: string, slug?: string, fields: string[] = []): void {
  if (!record.scopes.includes(scope) || (slug !== undefined && !record.allProjects && !record.projects.includes(slug)) || fields.some(f => !record.editableFields.includes(f))) {
    throw new PublishError('forbidden', '令牌不允许此操作、项目或字段；请查询 /capabilities');
  }
}

export async function editToken(dataDir: string, id: string, input?: unknown): Promise<void> {
  const policy = input === undefined ? null : validatePolicy(input, true);
  const lock = await acquireDataLock(dataDir, 'manage publisher token');
  try {
    const records = await readTokens(dataDir);
    const record = records.find(r => r.id === id);
    if (!record) throw new PublishError('invalid_request', '令牌不存在');
    if (policy) Object.assign(record, policy);
    await save(dataDir, policy ? records : records.filter(r => r.id !== id));
  } finally { await lock.release(); }
}
export async function tokenLog(dataDir: string, entry?: Record<string, unknown>) {
  const file = path.join(dataDir, 'admin', 'publisher-log.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  if (entry) { await fs.appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 }); return []; }
  try { return (await fs.readFile(file, 'utf8')).trim().split('\n').filter(Boolean).slice(-500).reverse().map(line => JSON.parse(line)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
