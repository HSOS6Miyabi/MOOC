export type HistoryFile={name:string;content:string;language?:string};
export type HistorySnapshot={files:readonly HistoryFile[];entrypoint?:string};
export type HistoryReason='auto'|'before-reset'|'before-restore';
export type CodeVersion={id:string;at:number;reason:HistoryReason;snapshot:HistorySnapshot};
export type CodeHistoryConfig={
 identity:string;
 key:string|null;
 reset:HistorySnapshot;
 resetLabel:string;
 resetActionLabel?:string;
 resetConfirmLabel?:string;
 sessionOnly?:boolean;
};
type HistoryStorage=Pick<Storage,'getItem'|'setItem'>;
type CodeHistoryPurpose='attempt'|'trial'|'author'|'reader'|'question'|'ai';

const prefix='smartcourse-code-history:v1:';
export const historyLimit=16;
export const historyMaxBytes=768*1024;
const lifetime=30*24*60*60*1000;
const encoder=new TextEncoder();
const bytes=(s:string)=>encoder.encode(s).length;
const idPart=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=260&&!/[\x00-\x1F\x7F]/.test(s);
const reason=(s:unknown):s is HistoryReason=>s==='auto'||s==='before-reset'||s==='before-restore';

export function makeCodeHistory(purpose:CodeHistoryPurpose,userId:string|null|undefined,scope:readonly string[],reset:HistorySnapshot,resetLabel:string,sessionOnly=false):CodeHistoryConfig{
 const identity=JSON.stringify([purpose,userId??null,...scope]);
 return {identity,key:!sessionOnly&&idPart(userId)&&scope.length>0&&scope.every(idPart)?prefix+identity:null,reset,resetLabel,sessionOnly};
}
export function historyMayAccess(mounted:boolean,disabled:boolean){
 return mounted&&!disabled;
}
export function historyWorkspaceLocked({readOnly,active,busy,role,connecting,conflict}:{
 readOnly:boolean;active:boolean;busy:boolean;role?:'connecting'|'reader'|'writer'|'offline';connecting:boolean;conflict:boolean;
}){
 return readOnly||!active||busy||connecting||role==='connecting'||role==='reader'||conflict;
}
export function sameHistorySnapshot(a:HistorySnapshot,b:HistorySnapshot){
 return a.entrypoint===b.entrypoint&&a.files.length===b.files.length&&a.files.every((f,i)=>{
  const other=b.files[i];
  return f.name===other.name&&f.content===other.content&&f.language===other.language;
 });
}
export function sameHistoryStructure(a:HistorySnapshot,b:HistorySnapshot){
 return a.entrypoint===b.entrypoint&&a.files.length===b.files.length&&a.files.every((file,i)=>
  file.name===b.files[i].name&&file.language===b.files[i].language);
}
export function cloneHistorySnapshot(input:HistorySnapshot):HistorySnapshot{
 return {files:input.files.map(f=>({name:f.name,content:f.content,...(f.language?{language:f.language}:{})})),...(input.entrypoint?{entrypoint:input.entrypoint}:{})};
}
function snapshot(value:unknown):HistorySnapshot|null{
 if(typeof value!=='object'||value===null)return null;
 const raw=value as {files?:unknown;entrypoint?:unknown};
 if(!Array.isArray(raw.files)||raw.files.length>64)return null;
 const names=new Set<string>(),files:HistoryFile[]=[];
 for(const f of raw.files){
  if(!f||typeof f!=='object'||!idPart(f.name)||bytes(f.name)>240||
    !f.name.split('/').every((part:string)=>part!=='.'&&part!=='..'&&/^[\p{L}\p{N}._$-]+$/u.test(part))||
    typeof f.content!=='string'||f.content.length>historyMaxBytes||names.has(f.name)||
    (f.language!==undefined&&(!idPart(f.language)||bytes(f.language)>40)))return null;
  names.add(f.name);files.push({name:f.name,content:f.content,...(f.language?{language:f.language}:{})});
 }
 if(raw.entrypoint!==undefined&&(!idPart(raw.entrypoint)||!names.has(raw.entrypoint)))return null;
 return {files,...(typeof raw.entrypoint==='string'?{entrypoint:raw.entrypoint}:{})};
}
const bounded=(raw:string)=>raw.length<=historyMaxBytes&&bytes(raw)<=historyMaxBytes;
const newest=(rows:CodeVersion[])=>rows.sort((a,b)=>b.at-a.at);
export function readCodeHistory(store:HistoryStorage,key:string,now=Date.now()):CodeVersion[]{
 const raw=store.getItem(key);
 if(!raw||!bounded(raw))return [];
 let data:unknown;
 try{data=JSON.parse(raw);}catch{return [];}
 if(!Array.isArray(data)||data.length>historyLimit)return [];
 const seen=new Set<string>();
 return newest(data.flatMap(v=>{
  if(!v||!idPart(v.id)||seen.has(v.id)||!reason(v.reason)||
    !Number.isSafeInteger(v.at)||v.at<now-lifetime||v.at>now+60000)return [];
  const checked=snapshot(v.snapshot);
  if(!checked)return [];
  seen.add(v.id);return [{id:v.id,at:v.at,reason:v.reason,snapshot:checked}];
 }));
}
export function appendCodeVersion(rows:readonly CodeVersion[],input:HistorySnapshot,why:HistoryReason,at=Date.now(),id:string=globalThis.crypto?.randomUUID?.()??`h-${at}-${Math.random().toString(36).slice(2)}`):{rows:CodeVersion[];raw:string}|null{
 const checked=snapshot(input);
 if(!checked)return null;
 const oldest=Math.max(0,at-lifetime);
 // Keep the earlier ID on idle dedup; a before-replacement capture gets an explicit reason.
 const valid=rows.filter(v=>v.at>=oldest&&v.id!==id);
 const prior=valid[0];
 const next=prior&&sameHistorySnapshot(prior.snapshot,checked)?
  (why==='auto'?valid:[{...prior,at,reason:why},...valid.slice(1)]):
  [{id,at,reason:why,snapshot:checked},...valid];
 const kept=next.slice(0,historyLimit);
 while(kept.length){
  const raw=JSON.stringify(kept);
  if(bounded(raw))return {rows:kept,raw};
  kept.pop();
 }
 return null;
}
export function writeCodeVersion(store:HistoryStorage,key:string,input:HistorySnapshot,why:HistoryReason,at=Date.now(),id?:string):CodeVersion[]|null{
 // Merge from current storage, not the component's snapshot of another tab.
 const next=appendCodeVersion(readCodeHistory(store,key,at),input,why,at,id);
 if(!next)return null;
 store.setItem(key,next.raw);
 return next.rows;
}

export function replaceCodeFromHistory(input:{current:HistorySnapshot;openedFrom:HistorySnapshot|null;requested:HistorySnapshot;disabled:boolean;
 validate?:(next:HistorySnapshot)=>boolean;checkpoint:(current:HistorySnapshot)=>boolean;apply:(next:HistorySnapshot)=>void}){
 const {current,openedFrom,requested,disabled,validate,checkpoint,apply}=input;
 if(disabled)return 'locked';
 if(!openedFrom||!sameHistorySnapshot(openedFrom,current))return 'changed';
 if(validate&&!validate(requested))return 'invalid';
 if(sameHistorySnapshot(requested,current))return 'same';
 if(!checkpoint(current))return 'checkpoint-failed';
 apply(cloneHistorySnapshot(requested));
 return 'applied';
}
