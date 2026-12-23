/** Stored course content. The array order is display order; ids survive edits and moves. */
type BlockBase={id:string;title?:string};
export type CourseCodeFile={name:string;content:string;language?:string};
export type CourseBlock=BlockBase&(
 {kind:'markdown';markdown:string}|
 {kind:'document';asset_id:string}|
 {kind:'attachment';asset_id:string}|
 {kind:'video';asset_id?:string;url?:string;subtitle_asset_id?:string}|
 {kind:'code';files:CourseCodeFile[];entrypoint?:string;language?:string}
);
export type AuthorCourseBlock=CourseBlock|BlockBase&{kind:'document'|'attachment';asset_id?:string};
export type CourseBlockKind=CourseBlock['kind'];
export const COURSE_BLOCK_KINDS=['markdown','video','document','attachment','code'] as const;
export const BLOCK_LABEL:Record<CourseBlockKind,string>={markdown:'正文',video:'视频',document:'文档',attachment:'附件',code:'代码'};
export const MAX_COURSE_BLOCKS=64,MAX_CODE_FILES=32,MAX_COURSE_FILES=128;
export const MAX_MARKDOWN_BYTES=1_000_000,MAX_CODE_FILE_BYTES=262_144,MAX_CONTENT_BYTES=1_500_000;
export const COURSE_ATTACHMENT_ACCEPT='.txt,.java,.zip';
export const isCourseAttachmentName=(name:string)=>/\.(?:txt|java|zip)$/i.test(name);
export const isCourseAttachmentMedia=(type:string)=>type==='text/plain'||type==='application/zip';
const encoder=new TextEncoder();
const bytes=(value:string)=>encoder.encode(value).length;
const validUUID=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
type LegacyCourse={kind?:string;body_markdown?:string;asset_id?:string|null;subtitle_asset_id?:string|null;blocks?:readonly AuthorCourseBlock[]|null};
type NewId=()=>string;
const makeId:NewId=()=>crypto.randomUUID();

export function makeCourseBlock(kind:CourseBlockKind,id:NewId=makeId):AuthorCourseBlock{
 const base={id:id()};
 if(kind==='markdown')return {...base,kind,markdown:''};
 if(kind==='code')return {...base,kind,files:[{name:'Main.java',content:''}]};
 return kind==='video'?{...base,kind:'video'}:{...base,kind};
}

export function courseDraftBlocks(source:LegacyCourse,id:NewId=makeId):AuthorCourseBlock[]{
 if(Array.isArray(source.blocks))return source.blocks.map((block:AuthorCourseBlock)=>{
  const {id,kind,title}=block,base={id,title};
  if(kind==='markdown')return {...base,kind,markdown:block.markdown};
  if(kind==='code')return {...base,kind,files:block.files.map(({name,content,language})=>({name,content,language})),entrypoint:block.entrypoint,language:block.language};
  if(kind==='video')return {...base,kind,asset_id:block.asset_id,url:block.url,subtitle_asset_id:block.subtitle_asset_id};
  return {...base,kind,asset_id:block.asset_id};
 });
 const blocks:AuthorCourseBlock[]=[];
 if(source.body_markdown?.trim())blocks.push({id:id(),kind:'markdown',markdown:source.body_markdown});
 if(source.asset_id){
  if(source.kind==='video'){
   blocks.push({id:id(),kind:'video',asset_id:source.asset_id,subtitle_asset_id:source.subtitle_asset_id||undefined});
  }else{
   blocks.push({id:id(),kind:'document',asset_id:source.asset_id});
  }
 }
 return blocks.length?blocks:[makeCourseBlock('markdown',id)];
}

export function moveCourseBlock<T extends {id:string}>(blocks:readonly T[],source:string,target:string):T[]{
 const from=blocks.findIndex(b=>b.id===source),to=blocks.findIndex(b=>b.id===target);
 if(from<0||to<0||from===to)return [...blocks];
 const next=[...blocks];
 next.splice(to,0,...next.splice(from,1));
 return next;
}

export function videoLink(value:string):string|undefined{
 if(!value.trim())return;
 try{
  const text=value.trim(),url=new URL(text);
  if((url.protocol==='https:'||url.protocol==='http:')&&url.hostname&&!url.username&&!url.password&&
     /^https?:\/\//iu.test(text)&&!/[\x00-\x20\x7F]/u.test(text))return text;
 }catch{/* An incomplete link is a draft, not a valid URL. */}
}

export function validCourseCodeFilename(path:string){
 return bytes(path)<=240&&path.split('/').every(part=>
  part!=='.'&&part!=='..'&&/^[\p{L}\p{N}._$-]+$/u.test(part)&&part.trim()===part);
}
// Course file systems are case-insensitive and cannot represent both a file
// and a descendant at the same path. Keep author and reader checks identical.
export function courseCodeNamesConflict(first:string,second:string){
 const a=first.toLowerCase(),b=second.toLowerCase();
 return a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
}
// Shared course-only rename guards preserve normal exam and remote workspace policies.
export function courseRenameKeyAllowed(event:{key:string;defaultPrevented:boolean;nativeEvent:{isComposing?:boolean};keyCode?:number},disabled:boolean){
 return !disabled&&event.key==='F2'&&!event.defaultPrevented&&!event.nativeEvent.isComposing&&event.keyCode!==229;
}
export function courseRenameContextAllowed(event:{defaultPrevented:boolean},disabled:boolean){
 return !disabled&&!event.defaultPrevented;
}
export function renameCourseCodeFile(files:readonly CourseCodeFile[],original:string,name:string,entrypoint?:string){
 if(!validCourseCodeFilename(name)||!files.some(file=>file.name===original)||
  files.some(file=>file.name!==original&&courseCodeNamesConflict(file.name,name)))return undefined;
 return {files:files.map(file=>file.name===original?{...file,name}:file),
  entrypoint:entrypoint===original?name:entrypoint};
}
export function knownCourseCodeLanguage(value?:string|null):'java'|'kotlin'|'python'|undefined{
 const lower=value?.toLowerCase();
 return lower==='java'||lower==='kotlin'||lower==='python'?lower:undefined;
}
export function courseCodeSyntax(file:CourseCodeFile,defaultLanguage?:string|null):'java'|'kotlin'|'python'|'plaintext'{
 if(file.language)return knownCourseCodeLanguage(file.language)??'plaintext';
 const name=(file.name.split('/').at(-1)??'').toLowerCase();
 if(name.endsWith('.java'))return 'java';
 if(name.endsWith('.kt')||name.endsWith('.kts'))return 'kotlin';
 if(name.endsWith('.py'))return 'python';
 return !name.includes('.')?knownCourseCodeLanguage(defaultLanguage)??'plaintext':'plaintext';
}
export function unusedCourseCodeName(files:readonly CourseCodeFile[]){
 const names=new Set(files.map(f=>f.name.toLowerCase()));
 let counter=1;
 while(names.has(counter===1?'main.java':'main'+counter+'.java'))counter++;
 return 'Main'+(counter===1?'':counter)+'.java';
}

type CompileResult={ok:true;blocks:CourseBlock[]}|{ok:false;id?:string;message:string};
export function compileCourseBlocks(input:readonly AuthorCourseBlock[]):CompileResult{
 if(!input.length)return {ok:false,message:'请至少添加一个内容块。'};
 if(input.length>MAX_COURSE_BLOCKS)return {ok:false,message:'每项内容最多添加 64 个内容块。'};
 let totalBytes=0,totalFiles=0;
 const out:CourseBlock[]=[],ids=new Set<string>();
 for(const block of input){
  const fail=(message:string):CompileResult=>({ok:false,id:block.id,message:BLOCK_LABEL[block.kind]+'：'+message});
  if(!validUUID(block.id)||ids.has(block.id))return fail('内容块编号无效或重复，请重新添加该块。');
  ids.add(block.id);
  const title=block.title?.trim()||undefined;
  if(title&&Array.from(title).length>200)return fail('标题不能超过 200 字。');
  const base={id:block.id,...(title?{title}:{})};
  if(block.kind==='markdown'){
   if(!block.markdown.trim())return fail('请输入正文，或者移除这个空内容块。');
   const n=bytes(block.markdown);
   if(n>MAX_MARKDOWN_BYTES)return fail('单块正文不得超过 1,000,000 字节。');
   totalBytes+=n;
   out.push({...base,kind:block.kind,markdown:block.markdown});
  }else if(block.kind==='video'){
   const text=block.url?.trim();
   if(Boolean(block.asset_id)===Boolean(text))return fail('请选择视频文件或填写播放链接，两者任选其一。');
   if(text&&!videoLink(text))return fail('请输入有效的 HTTP 或 HTTPS 播放链接。');
   if(block.asset_id&&!validUUID(block.asset_id))return fail('视频文件编号无效，请重新上传。');
   if(block.subtitle_asset_id&&!validUUID(block.subtitle_asset_id))return fail('字幕文件编号无效，请重新上传。');
   out.push({...base,kind:block.kind,...(block.asset_id?{asset_id:block.asset_id}:{url:text}),
    ...(block.subtitle_asset_id?{subtitle_asset_id:block.subtitle_asset_id}:{})});
  }else if(block.kind==='document'){
   if(!block.asset_id||!validUUID(block.asset_id))return fail('请先上传或关联一个文档。');
   out.push({...base,kind:block.kind,asset_id:block.asset_id});
  }else if(block.kind==='attachment'){
   if(!block.asset_id||!validUUID(block.asset_id))return fail('请先上传一个普通附件，或者移除这个空内容块。');
   out.push({...base,kind:block.kind,asset_id:block.asset_id});
  }else if(block.kind==='code'){
   if(!block.files.length||block.files.length>MAX_CODE_FILES)return fail('一个代码块需要 1 至 32 个文件。');
   const names=new Set<string>();
   totalFiles+=block.files.length;
   for(const file of block.files){
    const normalized=file.name.toLowerCase();
    if(!validCourseCodeFilename(file.name)||[...names].some(name=>courseCodeNamesConflict(name,normalized)))return fail('文件名需要是有效相对路径，且不能重复。');
    names.add(normalized);
    const n=bytes(file.content);
    if(n>MAX_CODE_FILE_BYTES)return fail('单个代码文件不得超过 256 KiB。');
    if(file.language&&bytes(file.language)>40)return fail('文件语言标记过长。');
    totalBytes+=n;
   }
   if(block.entrypoint&&!block.files.some(f=>f.name===block.entrypoint))return fail('入口文件必须属于当前代码块。');
   if(block.language&&bytes(block.language)>40)return fail('语言标记过长。');
   out.push({...base,kind:block.kind,files:block.files.map(({name,content,language})=>({name,content,...(language?{language}:{})})),
    ...(block.entrypoint?{entrypoint:block.entrypoint}:{}),...(block.language?{language:block.language}:{})});
  }
  if(totalFiles>MAX_COURSE_FILES)return fail('此内容最多包含 128 个代码文件。');
  if(totalBytes>MAX_CONTENT_BYTES)return fail('整项正文与代码总大小不得超过 1,500,000 字节。');
 }
 return {ok:true,blocks:out};
}
