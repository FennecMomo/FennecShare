import { contract } from './contract.js';
import { CHUNK_BYTES } from './chunks.js';
import { loadLimits } from '../../tools/lib/manifest.js';
import { MAX_MEDIA_BYTES } from '../../tools/lib/media.js';
/** Shared by the API and AI help: runtime limits reflect this instance's configuration. */
export function publisherSchema() {
    const limits = loadLimits();
    return {
        ...contract,
        help: '/help',
        services: { publicFeedback: '/api/feedback', updateManifest: '/api/updates/:slug/:platform/:channel/latest.json', management: '/api/publisher/v1/services', client: '/api/integration/client.mjs', patchAlgorithm: 'fad1' },
        chunkUploads: { basePath: '/api/publisher/v1/uploads', chunkBytes: CHUNK_BYTES, retentionDays: 7, kinds: ['web', 'download', 'release', 'update'], endpoints: ['POST /uploads', 'GET /uploads/:id', 'PUT /uploads/:id/chunks/:index', 'POST /uploads/:id/complete', 'DELETE /uploads/:id'] },
        limits: { ...limits, allowedDownloadExtensions: [...limits.allowedDownloadExtensions], maxMediaBytes: MAX_MEDIA_BYTES },
    };
}
