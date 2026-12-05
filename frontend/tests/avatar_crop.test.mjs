import test from 'node:test';
import assert from 'node:assert/strict';
import {AVATAR_SIZE,cropRect,initialCrop,renderCrop} from '../src/lib/avatarCrop.ts';

test('square crop centers landscape and portrait images',()=>{
 assert.equal(AVATAR_SIZE,512);
 assert.deepEqual(cropRect(1600,800,initialCrop),{x:400,y:0,side:800});
 assert.deepEqual(cropRect(800,1600,initialCrop),{x:0,y:400,side:800});
});
test('zoom and offsets stay inside image bounds',()=>{
 assert.deepEqual(cropRect(1600,800,{zoom:4,x:100,y:0}),{x:1400,y:0,side:200});
 assert.deepEqual(cropRect(800,1600,{zoom:2,x:-10,y:110}),{x:0,y:1200,side:400});
 assert.deepEqual(cropRect(800,800,{zoom:0,x:100,y:100}),{x:0,y:0,side:800});
 for(const [width,height] of [[1,1],[800,1200],[4000,1000],[5600,5600]]){
  for(const zoom of [1,1.5,2,4])for(const x of [0,25,50,100])for(const y of [0,25,50,100]){
   const r=cropRect(width,height,{zoom,x,y});
   assert(r.x>=0&&r.y>=0&&r.side>0&&r.x+r.side<=width+1e-8&&r.y+r.side<=height+1e-8);
  }
 }
});
test('large crops use successive high-quality downsampling',()=>{
 const steps=[];
 function makeCanvas(){
  const value={width:512,height:512};
  const context={imageSmoothingEnabled:false,imageSmoothingQuality:'low',clearRect(){},drawImage(...args){steps.push({smoothing:this.imageSmoothingEnabled,quality:this.imageSmoothingQuality,source:args[3],destination:args[7]});}};
  value.getContext=()=>context;
  return value;
 }
 const previous=globalThis.document;
 globalThis.document={createElement:()=>makeCanvas()};
 try{
  renderCrop({naturalWidth:4096,naturalHeight:4096},initialCrop,makeCanvas());
  assert.deepEqual(steps.map(s=>[s.source,s.destination]),[[4096,2048],[2048,1024],[1024,512]]);
  assert(steps.every(s=>s.smoothing&&s.quality==='high'));
 }finally{
  if(previous===undefined)delete globalThis.document;else globalThis.document=previous;
 }
});
