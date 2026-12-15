import { publishUpdate } from '../services/updates.js';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import type { PublisherConfig } from '../config.js';
import { authorize, type TokenRecord } from './tokens.js';
import { loadLimits } from '../../tools/lib/manifest.js';
import { acquireDataLock } from '../../tools/lib/lock.js';
import { updateProjectWeb } from '../../tools/lib/web.js';
import { upsertProjectDownload } from '../../tools/lib/downloads.js';
import { publishBundle } from './bundle.js';
import { isValidSlug } from '../../shared/catalog.js';
import { isSafeFileName } from '../../shared/paths.js';
import { PLATFORMS, type Platform } from '../../shared/types.js';
import { PublishError } from '../../tools/lib/errors.js';
import { sendJson } from '../http.js';

export const CHUNK_BYTES = 2 * 1024 * 1024;
const TTL = 7 * 86400000;
interface Spec { slug: string; kind: 'web' | 'download' | 'release' | 'update'; fileName: string; size: number; sha256: string; platform?: Platform; version?: string; isDefault?: boolean; entry?: string; crossOriginIsolation?: boolean; dryRun?: boolean; channel?: string; notes?: string }
interface Upload { id: string; owner: string; spec: Spec; state: 'uploading' | 'publishing' | 'completed' | 'failed'; updatedAt: number; result?: unknown; error?: string }
export function createChunkRouter(config: PublisherConfig, actor: (res: Response) => { owner: string; token?: TokenRecord }) {
  const router = express.Router();
  const root = path.join(config.dataDir, 'uploads');
  const active = new Set<string>();
  const directory = (id: string) => { if (!/^[a-f0-9]{64}$/.test(id)) throw new PublishError('invalid_request', '上传ID不合法'); return path.join(root, id); };
  const save = async (u: Upload) => {
    u.updatedAt = Date.now();
    const dest = path.join(directory(u.id), 'upload.json'); const tmp = `${dest}.${randomBytes(6).toString('hex')}`;
    await fs.writeFile(tmp, JSON.stringify(u)); await fs.rename(tmp, dest);
  };
  const permission = (res: Response, spec: Spec) => {
    const { token } = actor(res);
    if (token) authorize(token, spec.kind === 'update' ? 'updates' : spec.kind === 'download' ? 'downloads' : spec.kind === 'release' ? 'releases' : 'web', spec.slug);
  };
  const read = async (id: string, res: Response) => {
    let u: Upload;
    try { u = JSON.parse(await fs.readFile(path.join(directory(id), 'upload.json'), 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new PublishError('project_not_found', '上传任务不存在或已清理'); throw e; }
    if (u.owner !== actor(res).owner) throw new PublishError('forbidden', '上传任务不属于此凭据');
    permission(res, u.spec); return u;
  };
  const view = async (u: Upload) => ({ ...u, state:u.state==='publishing'&&!active.has(u.id)?'interrupted':u.state, owner: undefined, chunkBytes: CHUNK_BYTES, chunks: (await fs.readdir(directory(u.id))).filter(n => /^\d+\.part$/.test(n)).map(n => Number(n.split('.')[0])).sort((a,b)=>a-b), expiresAt: new Date(u.updatedAt + TTL).toISOString() });
  const wrap = (fn: (req: Request,res: Response)=>Promise<void>) => async (req: Request,res: Response,next: NextFunction) => { try { await fn(req,res); } catch(e) { next(e); } };
  router.use(express.json({limit:'32kb'}));
  router.post('/', wrap(async (req,res) => {
    const s = req.body as Spec;
    if (!s || !isValidSlug(s.slug) || !['web','download','release','update'].includes(s.kind) || typeof s.fileName !== 'string' || !isSafeFileName(s.fileName) || !Number.isSafeInteger(s.size) || s.size <= 0 || !/^[a-f0-9]{64}$/.test(s.sha256)) throw new PublishError('invalid_request', '需要slug/kind/原始fileName/size/sha256');
    const limit = (s.kind === 'download'||s.kind === 'update') ? loadLimits().maxDownloadBytes : loadLimits().maxZipBytes;
    if (s.size > limit) throw new PublishError('invalid_request', '文件超过发布大小上限');
    if ((s.kind === 'download'||s.kind === 'update') && (!(PLATFORMS as readonly unknown[]).includes(s.platform) || (actor(res).token && (typeof s.version !== 'string' || !s.version.trim())) || (s.version !== undefined && (typeof s.version !== 'string' || s.version.length > 40)))) throw new PublishError('invalid_request', '下载需要platform和version');
    for (const key of ['isDefault','crossOriginIsolation','dryRun'] as const) if (s[key] !== undefined && typeof s[key] !== 'boolean') throw new PublishError('invalid_request', `${key}必须是布尔值`);
    if (s.entry !== undefined && typeof s.entry !== 'string') throw new PublishError('invalid_request','entry必须是字符串');
    if(s.channel!==undefined&&!/^[a-z0-9-]{1,32}$/.test(s.channel))throw new PublishError('invalid_request','渠道不合法');
    if(s.notes!==undefined&&(typeof s.notes!=='string'||s.notes.length>20000))throw new PublishError('invalid_request','更新说明不合法');
    permission(res,s);
    const spec: Spec = { ...(s.channel!==undefined?{channel:s.channel}:{}), ...(s.notes!==undefined?{notes:s.notes}:{}), slug:s.slug,kind:s.kind,fileName:s.fileName,size:s.size,sha256:s.sha256, ...(s.platform !== undefined ? {platform:s.platform}:{}), ...(s.version !== undefined ? {version:s.version}:{}), ...(s.isDefault !== undefined ? {isDefault:s.isDefault}:{}), ...(s.entry !== undefined ? {entry:s.entry}:{}), ...(s.crossOriginIsolation !== undefined ? {crossOriginIsolation:s.crossOriginIsolation}:{}), ...(s.dryRun !== undefined ? {dryRun:s.dryRun}:{}) };
    const owner = actor(res).owner;
    const id = createHash('sha256').update(JSON.stringify({ owner, spec })).digest('hex');
    await fs.mkdir(root,{recursive:true});
    // Lazy cleanup of abandoned staging; never remove an in-flight publication.
    for (const name of await fs.readdir(root)) {
      if (!/^[a-f0-9]{64}$/.test(name) || name === id) continue;
      try { const old: Upload = JSON.parse(await fs.readFile(path.join(root,name,'upload.json'),'utf8')); if (Date.now()-old.updatedAt > TTL && old.state !== 'publishing') { const lock=await acquireDataLock(directory(name),'expire upload',{waitMs:0}); try { await fs.rm(directory(name),{recursive:true,force:true}); } finally { await lock.release(); } } } catch { /* another request may be using or removing this task */ }
    }
    await fs.mkdir(directory(id),{recursive:true}); const lock=await acquireDataLock(directory(id),'create upload');
    try {
      let u: Upload;
      try { u=await read(id,res); } catch(e) { if (!(e instanceof PublishError) || e.code !== 'project_not_found') throw e; u={id,owner,spec,state:'uploading',updatedAt:Date.now()}; await save(u); }
      sendJson(res,200,await view(u));
    } finally { await lock.release(); }
  }));
  router.get('/:id',wrap(async(req,res)=>{sendJson(res,200,await view(await read(String(req.params.id),res)));}));
  router.put('/:id/chunks/:index',express.raw({type:()=>true,limit:CHUNK_BYTES}),wrap(async(req,res)=>{
    const id=String(req.params.id); const lock=await acquireDataLock(directory(id),'write chunk');
    try {
      const u=await read(id,res); if(u.state!=='uploading') throw new PublishError('revision_conflict','任务已进入发布阶段');
      const index=Number(req.params.index); const count=Math.ceil(u.spec.size/CHUNK_BYTES);
      if(!Number.isInteger(index)||index<0||index>=count||!Buffer.isBuffer(req.body)||req.body.length!==Math.min(CHUNK_BYTES,u.spec.size-index*CHUNK_BYTES)) throw new PublishError('invalid_request','分片序号或长度不匹配');
      if(createHash('sha256').update(req.body).digest('hex')!==req.get('x-content-sha256')) throw new PublishError('hash_mismatch','分片哈希不匹配');
      const part=path.join(directory(id),`${index}.part`);const tmp=`${part}.${randomBytes(6).toString('hex')}`;
      await fs.writeFile(tmp,req.body);await fs.rename(tmp,part);await save(u);sendJson(res,200,{ok:true,index});
    } finally {await lock.release();}
  }));
  const finish=async(u:Upload,resActor:ReturnType<typeof actor>)=>{
    const dest=path.join(directory(u.id),'assembled');
    try {
      const hash=createHash('sha256');const out=await fs.open(dest,'w');let size=0;
      try {for(let i=0;i<Math.ceil(u.spec.size/CHUNK_BYTES);i++) for await(const data of createReadStream(path.join(directory(u.id),`${i}.part`))){ const bytes=Buffer.from(data);hash.update(bytes);size+=bytes.length;await out.writeFile(bytes); }} finally {await out.close();}
      if(size!==u.spec.size||hash.digest('hex')!==u.spec.sha256) throw new Error('完整文件SHA-256或长度不匹配');
      const s=u.spec;
      if(s.kind==='update') u.result=await publishUpdate(config,s.slug,{filePath:dest,fileName:s.fileName,platform:s.platform!,version:s.version!,channel:s.channel,notes:s.notes});
      else if(s.kind==='web') u.result=await updateProjectWeb(config,s.slug,{filePath:dest,fileName:s.fileName,entry:s.entry,crossOriginIsolation:s.crossOriginIsolation});
      else if(s.kind==='download') u.result=await upsertProjectDownload(config,s.slug,{filePath:dest,fileName:s.fileName,platform:s.platform!,version:s.version,isDefault:s.isDefault});
      else {
        const token=resActor.token ?? {id:'admin',name:'admin',allProjects:true,projects:[],scopes:['releases','web','downloads','metadata'],editableFields:['displayVersion'],expiresAt:new Date(Date.now()+86400000).toISOString(),digest:'',createdAt:'',revokedAt:null};
        u.result=await publishBundle(config,token,s.slug,dest,s.dryRun===true);
      }
      u.state='completed';await save(u);
      for (const f of await fs.readdir(directory(u.id))) if (/^\d+\.part$/.test(f)||f==='assembled') await fs.rm(path.join(directory(u.id),f),{force:true});
    } catch { if(u.state!=='completed'){u.state='failed';u.error='合并或发布未完成；请检查项目状态与历史后处理，不要盲目重新发布';await save(u);} }
  };
  router.post('/:id/complete',wrap(async(req,res)=>{
    const id=String(req.params.id);const lock=await acquireDataLock(directory(id),'complete upload');
    try {const u=await read(id,res);if(u.state==='uploading'){
      const parts=(await view(u)).chunks;
      if(parts.length!==Math.ceil(u.spec.size/CHUNK_BYTES)) throw new PublishError('invalid_request','仍缺少分片');
      u.state='publishing';await save(u);active.add(id);void finish(u,actor(res)).catch(()=>{}).finally(()=>active.delete(id));
    }sendJson(res,202,await view(u));}finally{await lock.release();}
  }));
  router.delete('/:id',wrap(async(req,res)=>{const id=String(req.params.id);const lock=await acquireDataLock(directory(id),'cancel upload');try{const u=await read(id,res);if(u.state==='publishing'&&active.has(id))throw new PublishError('revision_conflict','发布中不能取消；服务重启后请先核查发布结果');await fs.rm(directory(id),{recursive:true,force:true});sendJson(res,200,{ok:true});}finally{await lock.release();}}));
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const code=error instanceof PublishError ? error.code : (error as {status?:number})?.status===413 ? 'too_large' : 'upload_error';
    sendJson(res, code==='forbidden'?403:code==='project_not_found'?404:code==='revision_conflict'||code==='lock_busy'?409:code==='too_large'?413:400, {error:{code,message:error instanceof PublishError ? error.message : '上传请求未完成，请查询任务状态'}});
  });
  return router;
}
