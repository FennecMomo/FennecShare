import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import { createApp } from '../dist/server/app.js';
import {createLogger} from '../dist/server/logger.js';
import {issueToken} from '../dist/server/publisher/tokens.js';
import {createProject} from '../dist/tools/lib/create.js';
import {buildZip} from '../dist/tools/lib/ziptest.js';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'chunk-smoke-'));
const config={dataDir:path.join(root,'data'),publicBaseUrl:null,logLevel:'error'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const server=http.createServer(createApp({config:{...config,host:'127.0.0.1',port:0,webDistDir:path.resolve('dist/web')},logger:createLogger('error')}).app);
const child=(args,env)=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,args,{env:{...process.env,...env},windowsHide:true});let text='';p.stdout.on('data',b=>text+=b);p.stderr.on('data',()=>{});p.on('error',reject);p.on('close',code=>resolve({code,text}));});
try{
 await createProject(config,{slug:'upload-smoke',title:'Temporary',summary:'temporary',categories:['web']});
 const {token}=await issueToken(config.dataDir,{name:'test',projects:['upload-smoke'],scopes:['read','downloads','web','releases','metadata'],editableFields:['displayVersion'],expiresAt:new Date(Date.now()+86400000).toISOString()});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
 const call=async(route,init={})=>{const r=await fetch(base+'/api/publisher/v1/uploads'+route,{...init,headers:{Authorization:`Bearer ${token}`,...init.headers}});assert(r.ok,`HTTP ${r.status}`);return r.json();};
 const bytes=randomBytes(3*1024*1024+17);const spec={slug:'upload-smoke',kind:'download',fileName:'Original.exe',size:bytes.length,sha256:hash(bytes),platform:'windows',version:'1.0'};
 const create=()=>call('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(spec)});
 let task=await create();const id=task.id;
 const put=async(i)=>{const b=bytes.subarray(i*task.chunkBytes,(i+1)*task.chunkBytes);await call(`/${id}/chunks/${i}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Content-SHA256':hash(b)},body:b});};
 await put(0);task=await create();assert.equal(task.id,id);assert.deepEqual(task.chunks,[0]);await put(1);
 await call(`/${id}/complete`,{method:'POST'});for(let i=0;i<100;i++){task=await call(`/${id}`);if(task.state!=='publishing')break;await new Promise(r=>setTimeout(r,50));}
 assert.equal(task.state,'completed');assert.equal(task.result.download.sha256,spec.sha256);
 const again=await call(`/${id}/complete`,{method:'POST'});assert.equal(again.result.releaseId,task.result.releaseId);
 const tokenPath=path.join(root,'credential');await fs.writeFile(tokenPath,token);const env={FENNEC_BASE_URL:base,FENNEC_TOKEN_FILE:tokenPath};
 const zip=path.join(root,'Original.zip');await fs.writeFile(zip,buildZip([{name:'Original.html',content:'<!doctype html><title>Original</title>'},{name:'asset.bin',content:bytes}]));
 const cli=await child(['docs/skills/fennec-share-upload/scripts/upload.mjs','web','--slug','upload-smoke','--file',zip,'--entry','Original.html'],env);assert.equal(cli.code,0);assert.equal(JSON.parse(cli.text).entry,'Original.html');
 const full=await fs.readFile(path.join(config.dataDir,'projects/upload-smoke/releases',task.result.releaseId,'downloads/01-'+spec.sha256.slice(0,8)+'.exe'));assert.deepEqual(full,bytes);
 console.log('PASS: partial upload resume, multi-chunk merge/hash, file-backed publish, receipt reuse, portable client ZIP upload');
}finally{await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});}
