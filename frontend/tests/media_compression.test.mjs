import assert from 'node:assert/strict';
import test from 'node:test';
import {fitAvif} from '../src/lib/mediaCompression.ts';

function encoder(){
 let width=1000,height=1000;
 const calls=[];
 const resize=(w,h)=>{width=w;height=h;};
 const encode=async(quality,lossless=false)=>{
  calls.push({quality,lossless,width,height});
  return new Blob([new Uint8Array(Math.ceil(width*height*(lossless?1.6:quality/100)))],{type:'image/avif'});
 };
 return {calls,resize,encode};
}

test('uses quality 95 immediately when the limit is generous',async()=>{
 const e=encoder();
 const result=await fitAvif(1000,1000,1_000_000,false,e.encode,e.resize);
 assert.equal(result.size,950_000);
 assert.deepEqual(e.calls.map(c=>c.quality),[95]);
});

test('reduces quality before reducing image dimensions',async()=>{
 const e=encoder();
 const result=await fitAvif(1000,1000,550_000,false,e.encode,e.resize);
 assert.ok(result.size<=550_000&&result.size>=500_000);
 assert.ok(e.calls.every(c=>c.width===1000&&c.height===1000));
});

test('tries lossless when selected and reduces dimensions when necessary',async()=>{
 const e=encoder();
 const result=await fitAvif(1000,1000,50_000,true,e.encode,e.resize);
 assert.ok(result.size<=50_000);
 assert.equal(e.calls[0].lossless,true);
 assert.ok(e.calls.some(c=>c.width<1000&&c.height<1000));
});

test('rejects a target which cannot contain the encoded file',async()=>{
 const encode=async()=>new Blob([new Uint8Array(100)]);
 await assert.rejects(fitAvif(1,1,99,false,encode,()=>{}),/超过/);
});

test('honors cancellation before encoding',async()=>{
 const e=encoder(),controller=new AbortController();
 controller.abort();
 await assert.rejects(fitAvif(1000,1000,1_000_000,false,e.encode,e.resize,controller.signal),{name:'AbortError'});
 assert.equal(e.calls.length,0);
});
