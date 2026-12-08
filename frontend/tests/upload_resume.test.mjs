import assert from 'node:assert/strict';
import test from 'node:test';
import {ApiError,upload} from '../src/lib/api.ts';

const file=new File([new Uint8Array(21*1024*1024)],'lesson.pdf',{lastModified:42});
const key='smartcourse-upload:'+JSON.stringify([file.name,file.size,file.lastModified]);
const session={id:'existing',chunks:3,chunk_size:8*1024*1024,received:[]};
const asset={id:'original-asset',state:'ready'};
const json=(value,status=200)=>Response.json(value,{status});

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
 assert.deepEqual(await upload(file,false,value=>progress.push(value)),asset);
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
 const correctedKey='smartcourse-upload:'+JSON.stringify([correctedFile.name,correctedFile.size,correctedFile.lastModified]);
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
