import assert from 'node:assert/strict';
import test from 'node:test';
import {ApiError,authorizedFetch,readApiError,request,setMfaChallengeHandler,streamAssistant,upload} from '../src/lib/api.ts';

const path='/assistant/conversations/example/messages/stream';
const json=(value,status=200)=>Response.json(value,{status});
const plain=(value,status)=>new Response(value,{status,headers:{'Content-Type':'text/plain; charset=utf-8'}});

function accessEvents(t){
 const target=new EventTarget();let changes=0;
 target.addEventListener('access-mode-changed',()=>changes++);
 const channel=Object.getOwnPropertyDescriptor(globalThis,'BroadcastChannel');
 Object.defineProperty(globalThis,'BroadcastChannel',{configurable:true,value:class {postMessage(){}close(){}}});
 t.after(()=>{if(channel)Object.defineProperty(globalThis,'BroadcastChannel',channel);else delete globalThis.BroadcastChannel;});
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:target});
 t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'window',descriptor);else delete globalThis.window;setMfaChallengeHandler(null);});
 return ()=>changes;
}

test('API errors preserve JSON messages and HTTP status',async t=>{
 t.mock.method(globalThis,'fetch',async()=>json({error:'版本冲突'},409));
 await assert.rejects(request('/classes'),e=>e instanceof ApiError&&e.status===409&&e.message==='版本冲突');
});

test('framework errors preserve plain text and malformed error bodies use the status fallback',async()=>{
 for(const [response,status,message] of [
  [plain('Invalid URL: invalid UUID',400),400,'Invalid URL: invalid UUID'],
  [json(null,422),422,'请求失败 (422)'],
  [json({error:{}},400),400,'请求失败 (400)'],
  [new Response('<html>proxy error</html>',{status:502,headers:{'Content-Type':'text/html'}}),502,'请求失败 (502)'],
 ]){
  const error=await readApiError(response);
  assert.ok(error instanceof ApiError);assert.equal(error.status,status);assert.equal(error.message,message);
 }
});

test('successful JSON responses and 204 are decoded, invalid success responses are reported',async t=>{
 const responses=[json({id:'class'}),new Response(null,{status:204}),new Response('<html>unexpected</html>',{status:200})];
 t.mock.method(globalThis,'fetch',async()=>responses.shift());
 assert.deepEqual(await request('/classes'),{id:'class'});
 assert.equal(await request('/auth/logout','POST'),null);
 await assert.rejects(request('/classes'),e=>e instanceof ApiError&&e.status===200&&e.message.includes('响应格式无效'));
});

test('raw and JSON requests notify access changes exactly once on HTTP 423',async t=>{
 const changes=accessEvents(t);
 t.mock.method(globalThis,'fetch',async()=>json({error:'安全考试期间仅可访问指定考试'},423));
 assert.equal((await authorizedFetch('/integrations/tokens',{})).status,423);
 assert.equal(changes(),1);
 await assert.rejects(request('/classes'),e=>e instanceof ApiError&&e.status===423);
 assert.equal(changes(),2);
});

test('MFA write requests retry once and repeated 428 refreshes access state',async t=>{
 const changes=accessEvents(t);let challenges=0,calls=0;
 setMfaChallengeHandler(async()=>{challenges++;});
 t.mock.method(globalThis,'fetch',async()=>{calls++;return json({error:'需要身份验证'},428);});
 await assert.rejects(request('/classes','POST',{name:'example'}),e=>e instanceof ApiError&&e.status===428);
 assert.equal(challenges,1);assert.equal(calls,2);assert.equal(changes(),1);
});

test('an aborted MFA write does not start authentication or retry the request',async t=>{
 const changes=accessEvents(t);let challenges=0,calls=0;
 const controller=new AbortController();
 setMfaChallengeHandler(async()=>{challenges++;});
 t.mock.method(globalThis,'fetch',async()=>{calls++;controller.abort();return json({error:'需要身份验证'},428);});
 await assert.rejects(request('/classes','POST',{},controller.signal),e=>e.name==='AbortError');
 assert.equal(challenges,0);assert.equal(calls,1);assert.equal(changes(),0);
});

test('SSE decodes mixed line endings, split UTF-8 and complete events only',async t=>{
 const bytes=new TextEncoder().encode(': heartbeat\r\n\r\nevent: meta\r\ndata: {"id":"编号"}\r\n\r\nevent: delta\ndata: {"content":"回答"}\n\nevent: note\rdata:  leading\rdata: line\r\revent: done\r\ndata: {}\r\n\r\nevent: incomplete\ndata: {"ignored":true}\n');
 t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({start(controller){for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));controller.close();}}),{headers:{'Content-Type':'text/event-stream'}}));
 const events=[];
 await streamAssistant(path,{},(event,data)=>events.push([event,data]));
 assert.deepEqual(events,[['meta',{id:'编号'}],['delta',{content:'回答'}],['note',' leading\nline'],['done',{}]]);
});

test('SSE HTTP errors are returned as ApiError',async t=>{
 t.mock.method(globalThis,'fetch',async()=>plain('请求内容无效',422));
 await assert.rejects(streamAssistant(path,{},()=>assert.fail('unexpected event')),e=>e instanceof ApiError&&e.status===422&&e.message==='请求内容无效');
});

test('multipart upload propagates HTTP errors and rejects invalid success responses',async t=>{
 const replies=[{status:413,text:'请求体过大',type:'text/plain'},{status:200,text:'<html>unexpected</html>',type:'text/html'},{status:201,text:'{"id":"asset"}',type:'application/json'}];
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'XMLHttpRequest');
 Object.defineProperty(globalThis,'XMLHttpRequest',{configurable:true,value:class {
  upload={};open(){}getResponseHeader(){return this.type;}
  send(){const r=replies.shift();this.status=r.status;this.responseText=r.text;this.type=r.type;this.onload();}
 }});
 t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'XMLHttpRequest',descriptor);else delete globalThis.XMLHttpRequest;});
 t.mock.method(globalThis,'fetch',async()=>json({mode:'proxy'}));
 const file=new File(['contents'],'sample.txt');const progress=[];
 await assert.rejects(upload(file,false,p=>progress.push(p)),e=>e instanceof ApiError&&e.status===413&&e.message==='请求体过大');
 await assert.rejects(upload(file,false,p=>progress.push(p)),e=>e instanceof ApiError&&e.status===200);
 assert.deepEqual(await upload(file,false,p=>progress.push(p)),{id:'asset'});
 assert.deepEqual(progress,[100]);
});

test('network failures have a localized recoverable message and aborts retain their identity',async t=>{
 const mock=t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('Failed to fetch');});
 await assert.rejects(request('/classes'),e=>e instanceof ApiError&&e.status===0&&e.message.includes('网络连接'));
 mock.mock.mockImplementation(async()=>{throw new DOMException('Aborted','AbortError');});
 await assert.rejects(request('/classes'),e=>e.name==='AbortError');
});

test('SSE cancels an open response when an event handler fails',async t=>{
 const failure=new Error('event handler failed');
 let cancelled;
 const stream=new ReadableStream({
  start(controller){controller.enqueue(new TextEncoder().encode('event: delta\ndata: {"content":"回答"}\n\n'));},
  cancel(reason){cancelled=reason;}
 });
 t.mock.method(globalThis,'fetch',async()=>new Response(stream));
 await assert.rejects(streamAssistant(path,{},()=>{throw failure;}),error=>error===failure);
 assert.equal(cancelled,failure);
 assert.equal(stream.locked,false);
});

test('multipart MFA retries once and refreshes access state when verification is still required',async t=>{
 const changes=accessEvents(t);
 let challenges=0,calls=0;
 setMfaChallengeHandler(async()=>{challenges++;});
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'XMLHttpRequest');
 Object.defineProperty(globalThis,'XMLHttpRequest',{configurable:true,value:class {
  upload={};open(){}getResponseHeader(){return 'application/json';}
  send(){calls++;this.status=428;this.responseText='{"error":"需要身份验证"}';this.onload();}
 }});
 t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'XMLHttpRequest',descriptor);else delete globalThis.XMLHttpRequest;});
 t.mock.method(globalThis,'fetch',async()=>json({mode:'proxy'}));
 const file=new File(['contents'],'sample.txt');
 await assert.rejects(upload(file,false,()=>{}),error=>error instanceof ApiError&&error.status===428);
 assert.equal(challenges,1);
 assert.equal(calls,2);
 assert.equal(changes(),1);
 setMfaChallengeHandler(null);
 await assert.rejects(upload(file,false,()=>{}),error=>error instanceof ApiError&&error.status===428);
 assert.equal(calls,3);
 assert.equal(changes(),2);
});

for(const transport of ['fetch','multipart']){
 test('cancelling '+transport+' while MFA is pending rejects without waiting for verification',{timeout:5000},async t=>{
  const changes=accessEvents(t),controller=new AbortController();
  let release,started;
  const challenge=new Promise(resolve=>{release=resolve;});
  const begun=new Promise(resolve=>{started=resolve;});
  let calls=0;
  setMfaChallengeHandler(()=>{started();return challenge;});
  t.after(()=>release());
  if(transport==='multipart'){
   const descriptor=Object.getOwnPropertyDescriptor(globalThis,'XMLHttpRequest');
   Object.defineProperty(globalThis,'XMLHttpRequest',{configurable:true,value:class {
    upload={};open(){}getResponseHeader(){return 'application/json';}
    send(){calls++;this.status=428;this.responseText='{"error":"需要身份验证"}';this.onload();}
   }});
   t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'XMLHttpRequest',descriptor);else delete globalThis.XMLHttpRequest;});
   t.mock.method(globalThis,'fetch',async()=>json({mode:'proxy'}));
  }else t.mock.method(globalThis,'fetch',async()=>{calls++;return json({error:'需要身份验证'},428);});
  const pending=transport==='multipart'
   ?upload(new File(['contents'],'sample.txt'),false,()=>{},controller.signal)
   :request('/classes','POST',{},controller.signal);
  const rejected=assert.rejects(pending,error=>error.name==='AbortError');
  await begun;
  controller.abort();
  await rejected;
  assert.equal(calls,1);
  assert.equal(changes(),0);
  release();
  await challenge;
  await Promise.resolve();
  assert.equal(calls,1);
 });
}
