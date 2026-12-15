import { CATEGORIES, PLATFORMS } from '../../shared/types.js';
import { isValidSlug } from '../../shared/catalog.js';
import { PublishError } from '../../tools/lib/errors.js';
import { META_FIELDS, SCOPES } from './tokens.js';

export const metadataSchema = {
  title: { type: 'string', minLength: 1, maxLength: 120 },
  summary: { type: 'string', minLength: 1, maxLength: 400 },
  description: { type: 'string', maxLength: 20000 },
  categories: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: CATEGORIES } },
  tags: { type: 'array', maxItems: 30, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 20 } },
  displayVersion: { type: ['string', 'null'], maxLength: 40 },
  sortOrder: { type: 'integer', minimum: -100000, maximum: 100000 },
  demo: { type: 'boolean' },
  published: { type: 'boolean', default: false },
};
export const contract = {
  apiVersion: 1,
  basePath: '/api/publisher/v1',
  authentication: 'Authorization: Bearer <token>; token managed in admin or server-side CLI',
  scopes: SCOPES,
  humanAuthorization: 'Token permissions are a technical ceiling, not permission to change a project without its owner authorizing the task.',
  invariants: ['Keep original file names and bytes', 'No invented screenshot data', 'Unspecified metadata stays unchanged', 'slug is immutable', 'New projects default to unpublished'],
  schemas: {
    create: { type: 'object', additionalProperties: false, required: ['slug', 'title', 'summary', 'categories'], properties: { slug: { type: 'string', maxLength: 64, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' }, ...metadataSchema } },
    patch: { type: 'object', additionalProperties: false, minProperties: 1, properties: metadataSchema },
    release: { type: 'object', additionalProperties: false, properties: {
      displayVersion: metadataSchema.displayVersion,
      web: { type: 'object', additionalProperties: false, required: ['directory', 'entry'], properties: { directory: { type: 'string' }, entry: { type: 'string' }, spaFallback: { type: 'boolean' }, crossOriginIsolation: { type: 'boolean' } } },
      downloads: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['path', 'fileName', 'platform', 'version'], properties: { path: { type: 'string' }, fileName: { type: 'string' }, platform: { enum: PLATFORMS }, version: { type: 'string', minLength: 1, maxLength: 40 }, default: { type: 'boolean' } } } },
    }, anyOf: [{ required: ['web'] }, { required: ['downloads'] }] },
  },
  endpoints: [
    { method: 'GET', path: '/services/projects/:slug/services', scope: 'updates', purpose: 'Service settings and version generation status' },
    { method: 'PATCH', path: '/services/projects/:slug/services', scope: 'updates', purpose: 'acceptsFeedback and maxPatchRatio settings' },
    { method: 'POST', path: '/services/projects/:slug/updates', scope: 'updates', purpose: 'Publish from existing downloadId; optional channel and notes' },
    { method: 'PATCH', path: '/services/projects/:slug/updates/:id', scope: 'updates', purpose: 'Hide/restore version with hidden:boolean' },
    { method: 'GET', path: '/services/feedback', scope: 'feedback', purpose: 'Filter private feedback by slug/status/category/query/page' },
    { method: 'GET', path: '/services/feedback/:id', scope: 'feedback' },
    { method: 'PATCH', path: '/services/feedback/:id', scope: 'feedback', purpose: 'status, reply, rejectionReason' },

    { method: 'GET', path: '/schema', auth: false, purpose: 'Schemas, limits and workflow' },
    { method: 'GET', path: '/skill', auth: false, purpose: 'Portable SKILL.md' },
    { method: 'GET', path: '/capabilities', purpose: 'Current token project/scope/field permissions' },
    { method: 'GET', path: '/projects', scope: 'read' },
    { method: 'GET', path: '/projects/:slug', scope: 'read' },
    { method: 'POST', path: '/projects', scope: 'create', schema: 'create' },
    { method: 'PATCH', path: '/projects/:slug', scope: 'metadata', schema: 'patch' },
    { method: 'GET', path: '/projects/:slug/releases', scope: 'read', purpose: 'Release history' },
    { method: 'POST', path: '/projects/:slug/releases', scope: 'releases + web/downloads for included parts', contentType: 'application/zip', requiredHeaders: ['X-Content-SHA256'], purpose: 'Atomic release ZIP with root release.json; omitted content retained; optional ?dryRun=true' },
    { method: 'PUT', path: '/projects/:slug/web', scope: 'web', contentType: 'text/html or application/zip', requiredHeaders: ['X-File-Name', 'X-Content-SHA256'], optionalHeaders: ['X-Cross-Origin-Isolation: true|false'], purpose: 'HTML preserves its original name; ZIP supports ?entry=<original entry path>' },
    { method: 'PUT', path: '/projects/:slug/downloads', scope: 'downloads', contentType: 'application/octet-stream', requiredHeaders: ['X-File-Name', 'X-Platform', 'X-Version', 'X-Content-SHA256'], optionalHeaders: ['X-Default: true|false'], purpose: 'Publish a versioned artifact; same filename replaces current listing, old release retained' },
    { method: 'PUT', path: '/projects/:slug/cover', scope: 'media', requiredHeaders: ['X-Alt', 'X-Content-SHA256'], contentType: 'image/png|image/jpeg|image/webp' },
    { method: 'POST', path: '/projects/:slug/screenshots', scope: 'media', requiredHeaders: ['X-Alt', 'X-Content-SHA256'], contentType: 'image/png|image/jpeg|image/webp' },
  ],
  uploadHeaders: 'X-File-Name, X-Version and X-Alt are encodeURIComponent encoded UTF-8 strings. SHA256 is 64 lowercase hex characters of the raw request bytes.',
  retryPolicy: 'GET is safe to retry. After a write times out, read project/history and compare hash/version before retrying; no automatic write retries or exactly-once guarantee.',
  releaseWorkflow: 'Create draft; upload content or atomic release; verify hashes/URLs; PATCH published:true only when authorized. displayVersion is a separate metadata field; uploading a download never changes the title/summary or displayVersion.',
};
export function object(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublishError('invalid_request', `${label} 必须是对象`);
  const data = value as Record<string, unknown>;
  const unknown = Object.keys(data).filter(k => !allowed.includes(k));
  if (unknown.length) throw new PublishError('invalid_request', `${label} 未知或不可写字段：${unknown.join(', ')}`);
  return data;
}
export function metadata(value: unknown, creating = false): Record<string, unknown> {
  const data = object(value, creating ? ['slug', ...META_FIELDS] : META_FIELDS, 'metadata');
  if (creating && (typeof data.slug !== 'string' || !isValidSlug(data.slug))) throw new PublishError('invalid_request', 'slug 必填且必须是规范的小写标识');
  for (const name of creating ? ['title', 'summary', 'categories'] : []) if (!(name in data)) throw new PublishError('invalid_request', `${name} 必填`);
  if (!creating && !Object.keys(data).length) throw new PublishError('invalid_request', 'PATCH 不能为空');
  for (const [key, val] of Object.entries(data)) {
    if (key === 'slug') continue;
    const spec = metadataSchema[key as keyof typeof metadataSchema];
    if ('maxLength' in spec) {
      if (key === 'displayVersion' && val === null) continue;
      if (typeof val !== 'string' || val.length > spec.maxLength || (['title', 'summary'].includes(key) && !val.trim())) throw new PublishError('invalid_request', `${key} 字符串类型或长度不合法`);
    } else if (key === 'categories' || key === 'tags') {
      if (!Array.isArray(val) || !val.every(x => typeof x === 'string') || new Set(val).size !== val.length ||
          (key === 'categories' ? !val.length || val.some(x => !(CATEGORIES as readonly string[]).includes(x)) : val.length > 30 || val.some(x => !x.trim() || x.length > 20))) throw new PublishError('invalid_request', `${key} 数组不合法`);
    } else if (key === 'sortOrder') {
      if (!Number.isInteger(val) || Number(val) < -100000 || Number(val) > 100000) throw new PublishError('invalid_request', 'sortOrder 必须是 -100000 到 100000 的整数');
    } else if (typeof val !== 'boolean') throw new PublishError('invalid_request', `${key} 必须是布尔值`);
  }
  return data;
}
