'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.join(__dirname,'..','src');
const text=fs.readFileSync(path.join(root,'components','VideoUpload.tsx'),'utf8');
const css=fs.readFileSync(path.join(root,'style.css'),'utf8');
const sf=ts.createSourceFile('VideoUpload.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.deepEqual(sf.parseDiagnostics,[],'valid TSX syntax');
const tag=node=>node?.tagName?.getText(sf);
const wrappers=[],players=[];
function visit(node){
 if(ts.isJsxElement(node)&&tag(node.openingElement)==='ResizableCourseVideo')wrappers.push(node);
 if(ts.isJsxSelfClosingElement(node)&&tag(node)==='AdaptiveVideo')players.push(node);
 ts.forEachChild(node,visit);
}
visit(sf);
assert.equal(wrappers.length,2);
assert.equal(players.length,2);
const expected=[
 {label:'调整源视频高度',ref:'trialSourceVideo',other:'trialOutputVideo',src:'sourcePreview'},
 {label:'调整试编码结果高度',ref:'trialOutputVideo',other:'trialSourceVideo',src:'trial.url'}
];
for(const [i,wrapper] of wrappers.entries()){
 const exp=expected[i],player=players[i];
 const wrapperAttrs=wrapper.openingElement.attributes.properties;
 assert.equal(wrapperAttrs.length,1);
 assert.equal(wrapperAttrs[0].name.getText(sf),'label');
 assert.equal(wrapperAttrs[0].initializer.text,exp.label);
 assert.equal(tag(wrapper.parent.openingElement),'figure');
 assert.equal(player.parent,wrapper,'actual player stays in its own wrapper');
 const attrs=Object.fromEntries(player.attributes.properties.map(a=>[a.name.getText(sf),a.initializer?.getText(sf)??true]));
 const handler='{()=>syncTrialPosition('+exp.ref+'.current,'+exp.other+'.current)}';
 assert.deepEqual(attrs,{crossOrigin:'"anonymous"',ref:'{'+exp.ref+'}',className:'"course-video"',controls:true,playsInline:true,preload:'"metadata"',src:'{'+exp.src+'}',onTimeUpdate:handler,onSeeked:handler});
}
assert.match(text,/onClick=\{\(\)=>syncTrialPosition\(trialSourceVideo\.current,trialOutputVideo\.current,true\)\}/,'explicit synchronize button unchanged');
assert.match(css,/\.trial-comparison\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.match(css,/\.trial-comparison figure\{margin:0;min-width:0\}/);
assert.match(css,/\.trial-comparison \.embedded-video-frame\{margin-block:0\}/);
assert.match(css,/@media\(max-width:760px\)\{\.trial-comparison\{grid-template-columns:1fr\}\}/);
console.log('PASS actual VideoUpload dual-grip TSX contract, unchanged player props and bidirectional callbacks, responsive comparison CSS');
