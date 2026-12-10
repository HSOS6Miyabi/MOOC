import test from 'node:test';
import assert from 'node:assert/strict';
import {pdfCanvasSize} from '../src/lib/pdfCanvas.ts';

test('ordinary pages retain the requested display density up to twice the CSS resolution',()=>{
 assert.deepEqual(pdfCanvasSize(600,800,2),{width:1200,height:1600,transform:[2,0,0,2,0,0]});
 assert.deepEqual(pdfCanvasSize(600,800,3),pdfCanvasSize(600,800,2));
 assert.deepEqual(pdfCanvasSize(600,800,NaN),{width:600,height:800,transform:[1,0,0,1,0,0]});
});
test('large or extremely tall pages remain within the canvas allocation limits',()=>{
 for(const [width,height] of [[6000,8000],[800,40000],[40000,800],[50000,50000],[.01,100000]]){
  const canvas=pdfCanvasSize(width,height,2);
  assert.ok(canvas.width<=8192&&canvas.height<=8192&&canvas.width*canvas.height<=16_000_000);
  assert.ok(Math.abs(canvas.transform[0]*width-canvas.width)<1e-8);
  assert.ok(Math.abs(canvas.transform[3]*height-canvas.height)<1e-8);
 }
});
test('invalid page dimensions are rejected before allocating the canvas',()=>{
 for(const [width,height] of [[0,800],[600,-1],[Infinity,800],[600,NaN]])assert.throws(()=>pdfCanvasSize(width,height,2),/尺寸无效/);
});
