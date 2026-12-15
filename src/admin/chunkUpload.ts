import { hashFile } from './fileHash';
interface Task { id:string; state:string; chunkBytes:number; chunks:number[]; result?:{message:string}; error?:string }
export async function uploadFile(file:File,spec:Record<string,unknown>,progress:(message:string)=>void):Promise<{message:string}> {
 const call=async(path:string,init:RequestInit={})=>{
  const response=await fetch(`/api/admin/uploads${path}`,{...init,credentials:'same-origin',headers:{'x-fennec-admin':'1',...init.headers},signal:AbortSignal.timeout(120000)});
  const data=await response.json();if(!response.ok)throw new Error(data.error?.message??'上传失败');return data as Task;
 };
 progress('正在计算文件校验值…');const sha256=await hashFile(file);
 let task=await call('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...spec,fileName:file.name,size:file.size,sha256})});
 if(task.state==='uploading'){
  const received=new Set(task.chunks);const count=Math.ceil(file.size/task.chunkBytes);
  for(let i=0;i<count;i++){
   if(received.has(i))continue;
   const bytes=await file.slice(i*task.chunkBytes,(i+1)*task.chunkBytes).arrayBuffer();
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
   for(let attempt=0;;attempt++)try{await call(`/${task.id}/chunks/${i}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Content-SHA256':hash},body:bytes});break;}catch(error){if(attempt>=2)throw error;await new Promise(r=>setTimeout(r,1000*(attempt+1)));}
   progress(`上传 ${i+1}/${count} 片 · ${Math.round((i+1)/count*100)}%`);
  }
  try{task=await call(`/${task.id}/complete`,{method:'POST'});}catch{task=await call(`/${task.id}`);}
 }
 const deadline=Date.now()+30*60000;
 while(task.state==='publishing'&&Date.now()<deadline){progress('文件已上传，正在合并校验和发布…');await new Promise(r=>setTimeout(r,2000));task=await call(`/${task.id}`);}
 if(task.state!=='completed'||!task.result)throw new Error(`任务 ${task.id}：${task.state}。上传中可重新选择同一文件续传，发布未确认时先核查项目状态。`);
 return task.result;
}
