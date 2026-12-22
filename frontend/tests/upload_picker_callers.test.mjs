import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const discussion=readFileSync(new URL('../src/components/Discussion.tsx',import.meta.url),'utf8');
const avatar=readFileSync(new URL('../src/components/AvatarEditor.tsx',import.meta.url),'utf8');
function section(source,start,end){
 const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a);
 return source.slice(a,b);
}
function discussionFixture({busy=false,uploading=false,attachmentLimit=1024,images=[],pending=[],lossless=true,pickerFocused=false}={}){
 const state={error:'prior error',pending:pending.slice(),uploads:[],follow:[]};
 const picker={},restoreAttachmentFocus={current:null};
 let id=0;
 const source=section(discussion,' function attach(','\n\n return <div className="discussion">').replace('files:File[]','files').replace('created:PendingImage[]','created');
 const send=runInNewContext(source+'\nattach',{
  busy,uploading,attachmentLimit,images,pending,lossless,
  document:{activeElement:pickerFocused?picker:{}},pickerButtonRef:{current:picker},restoreAttachmentFocus,
  setError:value=>{state.error=value;},randomUuid:()=>String(++id),
  setPending:update=>{state.pending=update(state.pending);},
  uploadPending:(item,_owner,follow)=>{state.uploads.push(item);state.follow.push(follow);},
 });
 return {send,state,picker,restoreAttachmentFocus};
}
function avatarFixture({busy=false}={}){
 let nextId=0;
 const files=new Map(),revoked=[],state={error:'',selectionError:'',loading:false,filename:'',image:null,crop:null};
 const url={current:null},generation={current:0};
 class FakeImage {
  async decode(){const f=files.get(this.src);if(f.bad)throw Error('解码失败');this.naturalWidth=f.width;this.naturalHeight=f.height;}
 }
 const source=section(avatar,' async function select(',' function begin(').replace('file?:File','file').replace('(e as Error)','e');
 const select=runInNewContext(source+'\nselect',{
  busy,generation,imageUrl:url,alive:{current:true},
  drag:{current:null},points:{current:new Map()},pinch:{current:null},
  URL:{createObjectURL:file=>{const key='blob:fixture-'+(++nextId);files.set(key,file);return key;},revokeObjectURL:key=>revoked.push(key)},
  Image:FakeImage,setError:v=>state.error=v,setSelectionError:v=>state.selectionError=v,
  setLoading:v=>state.loading=v,
  setFilename:v=>state.filename=v,setImage:v=>state.image=v,setCrop:v=>state.crop=v,
  initialCrop:{zoom:1,x:50,y:50},
 });
 return {select,state,revoked,url};
}
test('discussion shares the native selector while its enclosing drop region stays the sole drop handler',()=>{
 assert.match(discussion, /<UploadPicker[^>]*inputLabel="选择或拖入附件"/);
 assert.match(discussion, /accept="image\/\*,video\/\*,\.pdf,\.docx,\.pptx,\.xlsx,\.txt,\.java,\.zip,\.vtt" multiple compact drop=\{false\}/);
 assert.match(discussion, /disabled=\{busy\|\|uploading\|\|attachmentLimit===null\} onFiles=\{files=>attach\(files,true\)\}/);
 assert.match(discussion, /if\(!uploading\)attach\(Array\.from\(e\.dataTransfer\.files\)\)/);
 assert.match(discussion, /upload\(item\.file,item\.lossless,[\s\S]*controller\.signal,attachmentLimit\?\?undefined,classId/);
 assert.match(discussion, /uploads\.delete\(id\);controller\?\.abort\(\)/);
 assert.match(discussion, /\{compose&&<div className="comment-compose"/);
});
test('actual discussion attach function preserves empty/disabled/count guards and queues valid files once',()=>{
 const file={name:'fixture.txt',size:1,type:'text/plain'};
 for(const options of [{busy:true},{uploading:true},{attachmentLimit:null}]){
  const f=discussionFixture(options);f.send([file]);assert.equal(f.state.uploads.length,0);assert.equal(f.state.error,'prior error');
 }
 const empty=discussionFixture();empty.send([]);assert.equal(empty.state.uploads.length,0);assert.equal(empty.state.error,'prior error');
 const over=discussionFixture({images:Array(7).fill({}),pending:[{}]});over.send([file]);
 assert.equal(over.state.uploads.length,0);assert.match(over.state.error,/最多 8 个/);
 const valid=discussionFixture();valid.send([file,{...file,name:'second.txt'}]);assert.equal(valid.state.uploads.length,2);assert.equal(valid.state.pending.length,2);
 assert.equal(valid.state.uploads[0].file,file);assert.equal(valid.state.uploads[0].lossless,true);
});
test('discussion native selection hands focus only to its first attachment if the picker was focused',()=>{
 const files=[{name:'first.txt',size:1},{name:'second.txt',size:1}];
 const native=discussionFixture({pickerFocused:true});native.send(files,true);
 assert.deepEqual(native.state.uploads.map(item=>item.file),files);
 assert.deepEqual(native.state.follow,[true,false]);
 assert.equal(native.restoreAttachmentFocus.current.origin,native.picker);
 assert.equal(native.restoreAttachmentFocus.current.kind,'pending');
 assert.equal(native.restoreAttachmentFocus.current.id,native.state.uploads[0].id);
 for(const [pickerFocused,fromPicker] of [[true,false],[false,true]]){
  const fixture=discussionFixture({pickerFocused});fixture.send(files,fromPicker);
  assert.deepEqual(fixture.state.uploads.map(item=>item.file),files);
  assert.deepEqual(fixture.state.follow,[false,false]);assert.equal(fixture.restoreAttachmentFocus.current,null);
 }
});
test('avatar shared picker retains exact accepted types, busy guard and uses the real decode/validation flow',async()=>{
 assert.match(avatar, /<UploadPicker[^>]*inputLabel="选择头像图片"[^>]*accept="image\/jpeg,image\/png,image\/webp,image\/avif" drop disabled=\{busy\}/s);
 assert.match(avatar, /onFiles=\{files=>void select\(files\[0\]\)\}/);
 assert.match(avatar, /if\(!image\|\|busy\|\|loading\)return;/);
 assert.match(avatar, /await onSave\(await avatarFile\(image,crop\)\)/);
 const f=avatarFixture();
 const image={name:'fixture.png',type:'image/png',size:12,width:100,height:80};
 await f.select(image);assert.equal(f.state.filename,image.name);assert.equal(f.state.image.naturalWidth,100);
 const prior=f.state.image,priorURL=f.url.current;
 const crop={zoom:2.35,x:72,y:18};f.state.crop=crop;
 await f.select();assert.equal(f.state.image,prior);assert.equal(f.state.error,'');assert.equal(f.state.selectionError,'');
 for(const [file,message] of [
  [{...image,name:'fixture.gif',type:'image/gif'},/请选择/],
  [{...image,size:0},/不能为空/],
  [{...image,width:8001,height:4000},/像素数量/],
  [{...image,bad:true},/^无法读取这张图片。请确认文件未损坏，再重新选择。$/],
 ]){
  await f.select(file);
  assert.match(f.state.selectionError,message);
  assert.equal(f.state.error,'');
  assert.equal(f.state.image,prior);
  assert.equal(f.state.crop,crop);
  assert.equal(f.state.filename,image.name);
  assert.equal(f.url.current,priorURL);
  assert.equal(f.state.loading,false);
 }
 await f.select(image);assert.notEqual(f.state.image,prior);assert.equal(f.state.crop.zoom,1);assert.equal(f.state.loading,false);
 assert.equal(f.state.selectionError,'');assert.equal(f.state.error,'');
 const busy=avatarFixture({busy:true});await busy.select(image);assert.equal(busy.state.image,null);assert.equal(busy.url.current,null);
});

import {LatestRequest,resolveRoster} from '../src/lib/latestRequest.ts';
const assessments=readFileSync(new URL('../src/screens/Assessments.tsx',import.meta.url),'utf8');
function rosterFixture(overrides={}){
 const viewRequests=new LatestRequest(),rosterReads=new LatestRequest();viewRequests.begin();
 const state={text:'previous',reading:false,error:''};
 const source=section(assessments,' async function readRosterFile(',' function importRoster()').replace('file?:File','file').replace('value:string','value');
 const handlers=runInNewContext(source+'\n({readRosterFile,editRosterText})',{
  viewRequests,rosterReads,busy:false,secureBusy:false,canSecure:true,review:{mode:'exam'},reviewReady:true,Error,...overrides,
  setRosterReading:value=>{state.reading=value;},setError:value=>{state.error=value;},setRosterText:value=>{state.text=value;},
 });
 return {state,...handlers,viewRequests};
}
function deferredRosterFile(){
 let resolve,reject;
 const pending=new Promise((res,rej)=>{resolve=res;reject=rej;});
 return {file:{text:()=>pending},resolve,reject};
}
test('teacher roster import is local, explicit, and stale file reads cannot overwrite newer selection or typing',async()=>{
 for(const options of [{busy:true},{secureBusy:true},{canSecure:false},{review:{mode:'lab'}},{reviewReady:false}]){
  let reads=0;const f=rosterFixture(options);await f.readRosterFile({text:async()=>{reads++;return 'ignored';}});assert.equal(reads,0);assert.equal(f.state.text,'previous');
 }
 const f=rosterFixture(),a=deferredRosterFile(),b=deferredRosterFile();
 await f.readRosterFile(undefined);assert.equal(f.state.text,'previous');assert.equal(f.state.reading,false);
 const pa=f.readRosterFile(a.file),pb=f.readRosterFile(b.file);assert.equal(f.state.reading,true);
 b.resolve('newer');await pb;assert.equal(f.state.text,'newer');assert.equal(f.state.reading,false);
 a.resolve('stale');await pa;assert.equal(f.state.text,'newer');
 const c=deferredRosterFile(),pc=f.readRosterFile(c.file);f.editRosterText('manual');c.resolve('stale');await pc;assert.equal(f.state.text,'manual');assert.equal(f.state.reading,false);
 const d=deferredRosterFile(),pd=f.readRosterFile(d.file);f.viewRequests.cancel();d.reject(Error('stale'));await pd;assert.equal(f.state.error,'');
 const failed=rosterFixture();await failed.readRosterFile({text:async()=>{throw Error('fixture read failure');}});assert.equal(failed.state.text,'previous');assert.equal(failed.state.error,'fixture read failure');assert.equal(failed.state.reading,false);
 assert.match(assessments,/canSecure&&review.mode==='exam'&&reviewReady&&<Panel title="安全考试模式"/);
 assert.match(assessments,/if\(rosterReading\)return;[\s\S]*resolveRoster\(rosterText,members\)/);
 assert.match(assessments,/if\(unknown.length\|\|ambiguous.length\)\{[\s\S]*return;[\s\S]*setRoster\(selected\)/);
 const members=[{id:'fixture-a',student_no:'001',username:'alpha'},{id:'fixture-b',student_no:'002',username:'beta'},{id:'fixture-c',student_no:'002',username:'gamma'}];
 assert.deepEqual(resolveRoster('001, alpha',members),{selected:['fixture-a'],unknown:[],ambiguous:[]});
 assert.deepEqual(resolveRoster('002 missing',members),{selected:[],unknown:['missing'],ambiguous:['002']});
});
