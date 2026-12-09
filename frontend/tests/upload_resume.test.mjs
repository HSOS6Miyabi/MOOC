import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {ApiError,upload} from '../src/lib/api.ts';

const file=new File([new Uint8Array(21*1024*1024)],'lesson.pdf',{lastModified:42});
async function sessionKey(file,direct=false){
 const digest=createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex');
 return (direct?'smartcourse-s3-upload-v2:':'smartcourse-upload-v2:')+JSON.stringify(direct?[file.name,file.size,digest,false,null]:[file.name,file.size,digest,null]);
}
const key=await sessionKey(file);
const session={id:'existing',chunks:3,chunk_size:8*1024*1024,received:[]};
const asset={id:'original-asset',state:'ready'};
const json=(value,status=200)=>Response.json(value,{status});

test('empty files are reported before creating a session or starting media conversion',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('Unexpected upload request'));
 for(const name of ['empty.txt','empty.png']){
  await assert.rejects(upload(new File([],name)),/文件不能为空/);
 }
});

function storage(t,initial=[],blocked=false){
 const values=new Map(initial);
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 const check=()=>{if(blocked)throw new DOMException('Storage disabled','SecurityError');};
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
  getItem(name){check();return values.get(name)??null;},
  setItem(name,value){check();values.set(name,value);},
  removeItem(name){check();values.delete(name);},
 }});
 t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;});
 return values;
}

test('completed upload resumes directly at completion without uploading deleted temporary parts',async t=>{
 const values=storage(t,[[key,session.id]]);
 const calls=[],progress=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push([url,options.method]);
  if(url==='/api/v1/uploads/existing')return json({...session,state:'completed'});
  if(url==='/api/v1/uploads/existing/complete')return json(asset);
  assert.fail('Unexpected request '+url);
 });
 assert.deepEqual(await upload(new File([file],file.name,{lastModified:43}),false,value=>progress.push(value)),asset);
 assert.deepEqual(calls,[['/api/v1/uploads/existing','GET'],['/api/v1/uploads/existing/complete','POST']]);
 assert.equal(values.has(key),false);
 assert.equal(progress.at(-1),100);
});

test('temporary status error preserves the session for a later retry',async t=>{
 const values=storage(t,[[key,session.id]]);
 t.mock.method(globalThis,'fetch',async(url)=>{
  assert.equal(url,'/api/v1/uploads/existing');
  return json({error:'Temporary service error'},503);
 });
 await assert.rejects(upload(file),error=>error instanceof ApiError&&error.status===503);
 assert.equal(values.get(key),session.id);
});

test('resumable upload works when browser storage is disabled',async t=>{
 storage(t,[],true);
 const parts=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  if(url==='/api/v1/storage/uploads')return json({mode:'proxy'});
  if(url==='/api/v1/uploads')return json(session);
  if(url==='/api/v1/uploads/existing/complete')return json(asset);
  if(url.startsWith('/api/v1/uploads/existing/chunks/')){
   parts.push(options.body.size);
   return json({received:true});
  }
  assert.fail('Unexpected request '+url);
 });
 assert.deepEqual(await upload(file),asset);
 assert.deepEqual(parts,[8*1024*1024,8*1024*1024,5*1024*1024]);
});

for(const direct of [false,true]){
 test((direct?'S3':'local')+' resumes from the number of bytes already stored',async t=>{
  const uploadKey=await sessionKey(file,direct);
  storage(t,[[uploadKey,session.id]]);
  const path='/api/v1/'+(direct?'storage/uploads':'uploads')+'/'+session.id;
  const progress=[],sent=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(url===path)return json({...session,mode:direct?'s3':undefined,received:[2]});
   if(url===path+'/complete')return json(asset);
   if(options.method==='POST'&&url.startsWith(path+'/parts/'))return json({error:'Use proxy upload'},503);
   if(options.method==='PUT'){sent.push(options.body.size);return json({received:true});}
   assert.fail('Unexpected request '+url);
  });
  assert.deepEqual(await upload(file,false,n=>progress.push(n)),asset);
  assert.deepEqual(sent,[session.chunk_size,session.chunk_size]);
  assert.deepEqual([...new Set(progress)],[5/21*100,13/21*100,100]);
 });
}

test('expired upload session is replaced without losing a valid new session',async t=>{
 const values=storage(t,[[key,session.id]]);
 t.mock.method(globalThis,'fetch',async(url)=>{
  if(url==='/api/v1/uploads/existing')return json({error:'Expired'},403);
  if(url==='/api/v1/uploads')return json({...session,id:'replacement'});
  if(url==='/api/v1/uploads/replacement/chunks/0')return json({error:'Temporary service error'},503);
  assert.fail('Unexpected request '+url);
 });
 await assert.rejects(upload(file),error=>error instanceof ApiError&&error.status===503);
 assert.equal(values.get(key),'replacement');
});

test('invalid Office content clears the resumable session before a corrected upload',async t=>{
 const correctedFile=new File([new Uint8Array(21*1024*1024)],'lesson.docx',{lastModified:42});
 const correctedKey=await sessionKey(correctedFile);
 const values=storage(t,[[correctedKey,session.id]]);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push([url,options.method]);
  if(url==='/api/v1/uploads/existing')return json({...session,received:[0,1,2]});
  if(url==='/api/v1/uploads/existing/complete')return json({error:'文件不是有效的 Office Open XML 文档'},422);
  if(url==='/api/v1/storage/uploads')return json({mode:'proxy'});
  if(url==='/api/v1/uploads')return json({...session,id:'replacement'});
  if(url.startsWith('/api/v1/uploads/replacement/chunks/'))return json({received:true});
  if(url==='/api/v1/uploads/replacement/complete')return json(asset);
  assert.fail('Unexpected request '+url);
 });
 await assert.rejects(upload(correctedFile),error=>error instanceof ApiError&&error.status===422);
 assert.equal(values.has(correctedKey),false);
 assert.deepEqual(await upload(correctedFile),asset);
 assert.deepEqual(calls.slice(0,4),[['/api/v1/uploads/existing','GET'],['/api/v1/uploads/existing/complete','POST'],['/api/v1/storage/uploads','POST'],['/api/v1/uploads','POST']]);
 assert.equal(values.has(correctedKey),false);
});

test('different files with identical metadata never share local or S3 upload sessions',async t=>{
 const changed=new File([file.slice(0,file.size-1),new Uint8Array([1])],file.name,{lastModified:file.lastModified});
 const oldDirectKey=await sessionKey(file,true);
 const oldMetadataKey='smartcourse-upload:'+JSON.stringify([file.name,file.size,file.lastModified]);
 const values=storage(t,[[key,'original-local'],[oldDirectKey,'original-s3'],[oldMetadataKey,'unverified']]);
 let mode='proxy',nextId='new-local';
 const calls=[],parts=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push([url,options.method]);
  if(url==='/api/v1/storage/uploads')return mode==='proxy'?json({mode:'proxy'}):json({...session,mode:'s3',id:nextId});
  if(url==='/api/v1/uploads')return json({...session,id:nextId});
  if(url==='/api/v1/uploads/'+nextId+'/complete'||url==='/api/v1/storage/uploads/'+nextId+'/complete')return json(asset);
  if(url.startsWith('/api/v1/uploads/'+nextId+'/chunks/')||url.startsWith('/api/v1/storage/uploads/'+nextId+'/parts/')){
   if(options.method==='POST')return json({error:'Use proxy upload'},503);
   parts.push(new Uint8Array(await options.body.arrayBuffer()).at(-1));return json({received:true});
  }
  assert.fail('Unexpected request '+url);
 });
 assert.deepEqual(await upload(changed),asset);
 assert.equal(calls[0][0],'/api/v1/storage/uploads');
 assert.deepEqual(parts,[0,0,1]);
 assert.equal(values.get(key),'original-local');
 assert.equal(values.get(oldDirectKey),'original-s3');
 assert.equal(values.has(await sessionKey(changed)),false);
 mode='s3';nextId='new-s3';calls.length=0;parts.length=0;
 assert.deepEqual(await upload(changed),asset);
 assert.equal(calls[0][0],'/api/v1/storage/uploads');
 assert.deepEqual(parts,[0,0,1]);
 assert.equal(values.get(key),'original-local');
 assert.equal(values.get(oldDirectKey),'original-s3');
 assert.equal(values.has(await sessionKey(changed,true)),false);
});

test('cancelling file verification never creates an upload session',async t=>{
 storage(t);
 const controller=new AbortController(),phases=[];
 t.mock.method(globalThis,'fetch',async()=>assert.fail('Unexpected upload request'));
 await assert.rejects(upload(file,false,undefined,controller.signal,undefined,undefined,phase=>{phases.push(phase);if(phase==='checking')controller.abort();}),error=>error.name==='AbortError');
 assert.deepEqual(phases,['checking']);
});
