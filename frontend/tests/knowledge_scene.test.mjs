import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKnowledgeGeometry,knowledgeNodes,knowledgeCanvasSize,projectKnowledgePoint,rotateKnowledgePoint} from '../src/lib/knowledgeScene.ts';
test('knowledge geometry is deterministic, finite and bounded',()=>{
 const a=createKnowledgeGeometry(),b=createKnowledgeGeometry();
 assert.equal(a.nodes.length,knowledgeNodes.length);
 assert.deepEqual(a.points,b.points);assert.deepEqual(a.lines,b.lines);
 assert.equal(a.points.length%7,0);assert.equal(a.lines.length%14,0);
 assert.ok(a.points.length/7<1200);assert.ok(a.lines.length/14<3500);
 assert.ok([...a.points,...a.lines].every(Number.isFinite));
 for(let offset=0;offset<a.points.length;offset+=7){
  const node=a.points[offset+5];assert.ok(node===-1||Number.isInteger(node)&&node>=0&&node<knowledgeNodes.length);
 }
});
test('rotation preserves distance and projection stays finite',()=>{
 const p=[1.2,-.9,1.1];
 for(const yaw of [0,.7,1.5,Math.PI,5.7])for(const pitch of [-1.05,0,1.05]){
  const r=rotateKnowledgePoint(p,yaw,pitch);
  assert.ok(Math.abs(Math.hypot(...r)-Math.hypot(...p))<1e-10);
  for(const aspect of [.75,1,1.5,2]){
   const projected=projectKnowledgePoint(p,yaw,pitch,aspect);
   assert.ok(projected.every(v=>Number.isFinite(v)&&Math.abs(v)<1.1));
  }
 }
});
test('canvas pixel budget is limited on high density and very large displays',()=>{
 for(const [w,h,d] of [[320,260,3],[1024,768,2],[3840,2160,4],[0,0,0]]){
  const [a,b]=knowledgeCanvasSize(w,h,d);
  assert.ok(a>=1&&b>=1);
  assert.ok(a*b<=1_055_000);
  if(w>0&&h>0)assert.ok(Math.abs(a/b-w/h)<.015);
 }
});
