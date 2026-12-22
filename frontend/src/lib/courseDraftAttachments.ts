import {useEffect,useRef,useState} from 'react';
import {request,type Asset} from './api';
import type {AuthorCourseBlock} from './courseBlocks';
import {watchDraftAsset} from './draftAsset';

type Entry={asset?:Asset;error?:string};
type Watch={cancel:()=>void};
type Run={scope:string;watches:Map<string,Watch>};
const empty=new Map<string,Entry>();
const key=(id:string)=>id.toLowerCase();
const validId=(id?:string):id is string=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(id);
const read=(id:string,signal:AbortSignal)=>request<Asset>(`/assets/${id}/metadata`,'GET',undefined,signal);
const stop=(run?:Run)=>{for(const w of run?.watches.values()??[])w.cancel();run?.watches.clear();};

export function useCourseDraftAttachments(scope:string,blocks:readonly AuthorCourseBlock[]){
 const ids=[...new Set(blocks.flatMap(b=>b.kind==='video'?[b.asset_id,b.subtitle_asset_id]:b.kind==='document'||b.kind==='attachment'?[b.asset_id]:[]).filter(validId).map(key))].sort();
 const signature=ids.join(',');
 const active=useRef<Run|undefined>(undefined);
 const [snapshot,setSnapshot]=useState<{run:Run;entries:Map<string,Entry>}>();
 const run=active.current;
 const entries=snapshot&&snapshot.run===run&&run?.scope===scope?snapshot.entries:empty;

 function watch(current:Run,id:string){
  current.watches.get(id)?.cancel();
  const w:Watch={cancel:()=>{}};
  current.watches.set(id,w);
  const record=(entry:Entry)=>{
   if(active.current!==current||current.watches.get(id)!==w)return;
   setSnapshot(prev=>prev?.run===current?{run:current,entries:new Map(prev.entries).set(id,entry)}:prev);
  };
  record({});
  w.cancel=watchDraftAsset(id,read,asset=>record({asset}),e=>record({error:(e as Error).message||'文件状态读取失败。'}));
 }
 useEffect(()=>{
  let current=active.current;
  if(!current||current.scope!==scope){
   stop(current);
   active.current=current={scope,watches:new Map()};
   setSnapshot({run:current,entries:new Map()});
  }
  const wanted=new Set(signature?signature.split(','):[]);
  for(const [id,w] of current.watches)if(!wanted.has(id)){w.cancel();current.watches.delete(id);}
  const owner=current;
  setSnapshot(prev=>prev?.run===owner&&[...prev.entries.keys()].some(id=>!wanted.has(id))?
   {run:owner,entries:new Map([...prev.entries].filter(([id])=>wanted.has(id)))}:prev);
  for(const id of wanted)if(!current.watches.has(id))watch(current,id);
 },[scope,signature]);
 useEffect(()=>()=>{stop(active.current);active.current=undefined;},[]);

 const get=(id:string)=>entries.get(key(id));
 const all=ids.map(get);
 const blockedReason=all.some(e=>e?.asset&&e.asset.state!=='processing'&&e.asset.state!=='ready')?'有附件处理失败或不可用，请更换或移除后再保存。':
  all.some(e=>!!e?.error)?'暂无法确认附件状态，请在对应内容块重新检查或移除附件。':
  all.some(e=>e?.asset?.state!=='ready')?'关联附件正在处理或检查，全部就绪后即可保存。':'';
 return {get,blockedReason,retry(id:string){
  const current=active.current,canonical=key(id);
  if(current?.scope===scope&&current.watches.has(canonical))watch(current,canonical);
 }};
}

export type CourseDraftAttachments=ReturnType<typeof useCourseDraftAttachments>;
