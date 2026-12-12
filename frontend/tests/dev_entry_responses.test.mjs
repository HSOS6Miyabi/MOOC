import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer as createNetServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const frontendRoot=fileURLToPath(new URL('../',import.meta.url));
const viteConfig=fileURLToPath(new URL('../vite.config.ts',import.meta.url));
const javascriptPaths=['/@vite/client','/src/bootstrap.ts','/@react-refresh'];

async function availableLoopbackPort(){
 const probe=createNetServer();
 await new Promise((resolve,reject)=>{
  probe.once('error',reject);
  probe.listen({host:'127.0.0.1',port:0},resolve);
 });
 const address=probe.address();
 assert.ok(address&&typeof address!=='string');
 await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 return address.port;
}

test('Vite development entry resources support matching validators and /login is UTF-8',async t=>{
 const port=await availableLoopbackPort();
 const server=await createServer({
  configFile:viteConfig,
  root:frontendRoot,
  server:{host:'127.0.0.1',port,strictPort:true,hmr:false}
 });
 t.after(()=>server.close());
 await server.listen();

 const address=server.httpServer.address();
 assert.ok(address&&typeof address!=='string');
 const origin=`http://127.0.0.1:${address.port}`;

 for(const path of javascriptPaths){
  const url=new URL(path,origin);
  const response=await fetch(url,{headers:{Accept:'*/*'}});
  assert.equal(response.status,200,`${path} initial response`);
  assert.match(response.headers.get('content-type')??'',/^(?:text|application)\/(?:javascript|ecmascript)/i,`${path} JavaScript MIME type`);
  assert.match(response.headers.get('cache-control')??'',/\bno-cache\b/i,`${path} cache control`);
  const etag=response.headers.get('etag');
  assert.ok(etag,`${path} ETag`);
  await response.arrayBuffer();

  const conditional=await fetch(url,{headers:{Accept:'*/*','If-None-Match':etag}});
  assert.equal(conditional.status,200,`${path} matching If-None-Match response`);
  assert.match(conditional.headers.get('content-type')??'',/^(?:text|application)\/(?:javascript|ecmascript)/i,`${path} conditional JavaScript MIME type`);
  assert.match(conditional.headers.get('cache-control')??'',/\bno-cache\b/i,`${path} conditional cache control`);
  await conditional.arrayBuffer();
 }

 const login=await fetch(new URL('/login',origin));
 assert.equal(login.status,200);
 assert.match(login.headers.get('content-type')??'',/text\/html/i);
 const bytes=new Uint8Array(await login.arrayBuffer());
 assert.deepEqual(Array.from(bytes.subarray(0,3)),[0xef,0xbb,0xbf]);
 const html=new TextDecoder('utf-8').decode(bytes);
 assert.match(html,/<meta charset="UTF-8"/i);
 assert.match(html,/正在加载智慧课程平台/);
});
