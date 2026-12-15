import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const command = args[0];
const value = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
const required = name => { const v = value(name); if (!v || v.startsWith('--')) throw new Error(`缺少 --${name}`); return v; };
async function main() {
  const base = new URL(process.env.FENNEC_BASE_URL || '');
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('FENNEC_BASE_URL 必须是无凭据的站点根 URL');
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) throw new Error('公网 API 必须使用 HTTPS');
  let route, method = 'GET', body, uploadSpec, uploadFile;
  const headers = {};
  if (command !== 'schema') {
    const token = (await fs.readFile(process.env.FENNEC_TOKEN_FILE || '', 'utf8')).trim();
    if (!/^fsp_[a-f0-9]{16}_[a-f0-9]{64}$/.test(token)) throw new Error('令牌文件格式不合法');
    headers.Authorization = `Bearer ${token}`;
  }
  const project = () => `/projects/${encodeURIComponent(required('slug'))}`;
  if (command === 'schema' || command === 'capabilities') route = `/${command}`;
  else if (command === 'upload-status' || command === 'upload-cancel') { route=`/uploads/${encodeURIComponent(required('id'))}`; method=command==='upload-cancel'?'DELETE':'GET'; }
  else if (command === 'update-status') route=`/services${project()}/services`;
  else if (command === 'list') route = '/projects';
  else if (command === 'get') route = project();
  else if (command === 'history') route = `${project()}/releases`;
  else if (command === 'create' || command === 'patch') {
    route = command === 'create' ? '/projects' : project();
    method = command === 'create' ? 'POST' : 'PATCH';
    body = JSON.stringify(JSON.parse(await fs.readFile(required('json'), 'utf8')));
    headers['Content-Type'] = 'application/json';
  } else {
    const routes = { web: 'web', download: 'downloads', release: 'releases', update: 'updates', cover: 'cover', screenshot: 'screenshots' };
    if (!routes[command]) throw new Error('支持 schema/capabilities/list/get/history/create/patch/web/download/release/cover/screenshot');
    route = `${project()}/${routes[command]}`;
    method = ['release', 'screenshot'].includes(command) ? 'POST' : 'PUT';
    const file = required('file');
    const chunked = ['web','download','release','update'].includes(command);
    if (!chunked) body = await fs.readFile(file);
    else { uploadFile=file; const hash=createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); uploadSpec={slug:required('slug'),kind:command,fileName:path.basename(file),size:(await fs.stat(file)).size,sha256:hash.digest('hex')}; }
    headers['Content-Type'] = command === 'web' && /\.html?$/i.test(file) ? 'text/html' : ['web', 'release'].includes(command) ? 'application/zip' : 'application/octet-stream';
    if (['cover', 'screenshot'].includes(command)) headers['Content-Type'] = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(file).toLowerCase()] || 'application/octet-stream';
    headers['X-Content-SHA256'] = uploadSpec?.sha256 ?? createHash('sha256').update(body).digest('hex');
    if (['web', 'download'].includes(command)) headers['X-File-Name'] = encodeURIComponent(path.basename(file));
    if (command === 'download') { headers['X-Platform'] = required('platform'); headers['X-Version'] = encodeURIComponent(required('version')); }
    if (['cover', 'screenshot'].includes(command)) headers['X-Alt'] = encodeURIComponent(required('alt'));
    for (const [option, header] of [['isolation', 'X-Cross-Origin-Isolation'], ['default', 'X-Default']]) {
      if (value(option) !== undefined) {
        if (!['true', 'false'].includes(value(option))) throw new Error(`--${option} 必须是 true 或 false`);
        headers[header] = value(option);
      }
    }
    const query = new URLSearchParams();
    if (value('entry')) query.set('entry', value('entry'));
    if (value('dry-run') !== undefined) { if (!['true', 'false'].includes(value('dry-run'))) throw new Error('--dry-run 必须是 true 或 false'); query.set('dryRun', value('dry-run')); }
    if (query.size) route += `?${query}`;
  }
  if(uploadSpec) {
    if(command==='download'||command==='update') Object.assign(uploadSpec,{platform:required('platform'),version:required('version'),isDefault:value('default')==='true'});
    if(command==='web') Object.assign(uploadSpec,{crossOriginIsolation:value('isolation')==='true',...(value('entry')?{entry:value('entry')}:{})});
    if(command==='update') Object.assign(uploadSpec,{channel:value('channel')??'stable',notes:value('notes-file')?await fs.readFile(value('notes-file'),'utf8'):''});
    if(command==='release') uploadSpec.dryRun=value('dry-run')==='true';
    await chunkUpload(base,headers.Authorization,uploadSpec,uploadFile); return;
  }
  const response = await fetch(new URL(`/api/publisher/v1${route}`, base), { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(300000) });
  const data = await response.json();
  console.log(JSON.stringify(data, null, 2));
  if (!response.ok) process.exitCode = 1;
}
main().catch(() => { console.error('请求未完成。分片任务可用相同参数重新执行续传；发布中/失败任务请先查询项目状态，不要删除后重建。'); process.exitCode = 1; });

async function chunkUpload(base, authorization, spec, file) {
  const url=new URL('/api/publisher/v1/uploads',base).href;
  const headers={Authorization:authorization};
  const call=async(path,init={})=>{
    const r=await fetch(url+path,{...init,headers:{...headers,...init.headers},redirect:'error',signal:AbortSignal.timeout(120000)});
    const data=await r.json();if(!r.ok)throw new Error(`Upload API ${r.status}: ${data.error?.message??'failed'}`);return data;
  };
  let task=await call('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(spec)});
  console.error(`上传任务 ${task.id}，已收到 ${task.chunks.length} 片；重新执行相同命令可续传。`);
  if(task.state==='uploading') {
    const handle=await fs.open(file,'r');
    try {
      const received=new Set(task.chunks); const count=Math.ceil(spec.size/task.chunkBytes);
      for(let i=0;i<count;i++) {
        if(received.has(i))continue;
        const bytes=Buffer.alloc(Math.min(task.chunkBytes,spec.size-i*task.chunkBytes));let offset=0;
        while(offset<bytes.length){const r=await handle.read(bytes,offset,bytes.length-offset,i*task.chunkBytes+offset);if(!r.bytesRead)throw new Error('文件在上传中发生变化');offset+=r.bytesRead;}
        for(let attempt=0;;attempt++) {
          try { await call(`/${task.id}/chunks/${i}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Content-SHA256':createHash('sha256').update(bytes).digest('hex')},body:bytes});break; }
          catch(e){if(attempt>=2)throw e;await new Promise(r=>setTimeout(r,1000*(attempt+1)));}
        }
        console.error(`上传进度 ${i+1}/${count}`);
      }
    } finally {await handle.close();}
    try {task=await call(`/${task.id}/complete`,{method:'POST'});}catch{task=await call(`/${task.id}`);if(task.state==='uploading')throw new Error('提交未确认，重新执行相同命令恢复');}
  }
  const deadline=Date.now()+30*60000;
  while(task.state==='publishing' && Date.now()<deadline){await new Promise(r=>setTimeout(r,2000));task=await call(`/${task.id}`);}
  if(task.state!=='completed')throw new Error(`任务${task.id}状态${task.state}；请查询任务及项目历史，不要删除重建后盲目重发`);
  console.log(JSON.stringify(task.result,null,2));
}
