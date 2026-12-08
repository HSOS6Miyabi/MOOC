import assert from 'node:assert/strict';
import test from 'node:test';
import {fitAvif} from '../src/lib/mediaCompression.ts';
import {parseEncodingTemplates,supportedVideoFilename,validEncodingParameters} from '../src/lib/videoEncodingPreferences.ts';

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

test('video upload selection agrees with the server format whitelist',()=>{
 assert.ok(['lesson.mp4','lesson.WEBM','lesson.mov'].every(supportedVideoFilename));
 assert.ok(['lesson.mkv','lesson.avi','lesson.mp4.exe','lesson','mp4'].every(name=>!supportedVideoFilename(name)));
});

test('video encoding parameters reject invalid input before work starts',()=>{
 const baseline={method:'server',encoder:'libvpx-vp9',crf:24,effort:2,cq:20,x264Preset:'medium',nvencPreset:'p6'};
 assert.equal(validEncodingParameters(baseline),true);
 assert.equal(validEncodingParameters({...baseline,crf:64}),false);
 assert.equal(validEncodingParameters({...baseline,effort:2.5}),false);
 assert.equal(validEncodingParameters({...baseline,method:'browser',encoder:'libx264'}),false);
 assert.equal(validEncodingParameters({...baseline,encoder:'libx264',crf:52}),false);
 assert.equal(validEncodingParameters({...baseline,encoder:'libx264',x264Preset:'invalid'}),false);
 assert.equal(validEncodingParameters({...baseline,encoder:'h264_nvenc',cq:-1}),false);
 assert.equal(validEncodingParameters({...baseline,encoder:'hevc_nvenc',nvencPreset:'p7'}),true);
});

test('persisted video templates tolerate missing legacy fields and malformed entries',()=>{
 assert.deepEqual(parseEncodingTemplates('not-json'),[]);
 assert.deepEqual(parseEncodingTemplates('{}'),[]);
 const parsed=parseEncodingTemplates(JSON.stringify([
  null,7,{}, {name:'Invalid',method:'browser',encoder:'h264_nvenc'},
  {name:'Invalid object',method:'server',encoder:{toString:null}},
  {name:'  Lesson  ',method:'server',encoder:'libx264',crf:63},
  {name:'Lesson',method:'server',encoder:'libx264',crf:22},
  {name:'Browser',method:'browser',encoder:'libvpx-vp9',effort:99}
 ]));
 assert.equal(parsed.length,2);
 assert.deepEqual(parsed.find(t=>t.name==='Lesson'),{name:'Lesson',method:'server',encoder:'libx264',crf:22,effort:2,cq:20,x264Preset:'medium',nvencPreset:'p6'});
 assert.equal(parsed.find(t=>t.name==='Browser').effort,2);
 assert.ok(parsed.every(validEncodingParameters));
});
