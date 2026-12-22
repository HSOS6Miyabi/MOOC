import {useEffect,useMemo,useRef,useState,useSyncExternalStore,type RefObject} from 'react';
import {codeLineStarts,editorLf,type CodeLanguage} from './codeTokenRoles';
import type {EditorSession} from './editorSession';

export type StaticSeverity=1|2|3|4;
type StaticPosition={line:number;character:number;offset:number};
export type StaticFinding={key:string;start:StaticPosition;end:StaticPosition;severity:StaticSeverity;message:string;source?:string};
export type StaticSnapshot={text:string;findings:StaticFinding[];incomplete:boolean};
export type StaticJump={snapshot:StaticSnapshot;finding:StaticFinding};
export type StaticState={phase:'checking'|'unavailable'|'hidden'}|{phase:'ready';snapshot:StaticSnapshot};

const MAX_FINDINGS=100,MAX_TEXT=200000,DELAY=620;
const object=(x:unknown):Record<string,unknown>|undefined=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:undefined;
const isInteger=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x);
const high=(n:number)=>0xd800<=n&&n<=0xdbff,low=(n:number)=>0xdc00<=n&&n<=0xdfff;
function position(value:unknown,text:string,starts:number[]):StaticPosition|undefined{
 const p=object(value),line=p?.line,character=p?.character;
 if(!isInteger(line)||!isInteger(character)||line<0||line>=starts.length||character<0)return;
 const begin=starts[line],limit=starts[line+1]===undefined?text.length:starts[line+1]-1;
 if(character>limit-begin)return;
 const offset=begin+character;
 // A range is expressed in UTF-16 units but cannot cut an astral code point.
 if(offset>begin&&offset<limit&&high(text.charCodeAt(offset-1))&&low(text.charCodeAt(offset)))return;
 return {line,character,offset};
}
export function decodeStaticDiagnostics(payload:unknown,source:string):StaticSnapshot|undefined{
 if(!Array.isArray(payload))return;
 const text=editorLf(source),starts=codeLineStarts(text),findings:StaticFinding[]=[];
 const seen=new Set<string>();
 let incomplete=payload.length>MAX_FINDINGS;
 for(const item of payload.slice(0,MAX_FINDINGS)){
  const d=object(item),range=object(d?.range),level=d?.severity;
  const start=position(range?.start,text,starts),end=position(range?.end,text,starts);
  const message=typeof d?.message==='string'?d.message.slice(0,800).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,' ').trim():'';
  if(!start||!end||end.offset<start.offset||(level!==1&&level!==2&&level!==3&&level!==4)||!message){incomplete=true;continue;}
  const provider=typeof d?.source==='string'?d.source.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,80):'';
  const key=JSON.stringify([start.offset,end.offset,level,message,provider]);
  if(seen.has(key))continue;
  seen.add(key);findings.push({key,start,end,severity:level,message,...(provider?{source:provider}:{})});
 }
 // Malformed-only output is not a successful "no errors" analysis.
 if(incomplete&&!findings.length)return;
 findings.sort((a,b)=>a.start.offset-b.start.offset||a.severity-b.severity);
 return {text,findings,incomplete};
}

function visiblePage(){return document.visibilityState!=='hidden';}
function subscribeVisibility(change:()=>void){
 document.addEventListener('visibilitychange',change);
 return()=>document.removeEventListener('visibilitychange',change);
}
function inViewport(node:HTMLElement|null){
 if(!node?.isConnected)return false;
 const box=node.getBoundingClientRect(),viewport=window.visualViewport;
 return box.width>0&&box.height>0&&box.bottom>(viewport?.offsetTop??0)&&box.right>(viewport?.offsetLeft??0)&&
  box.top<(viewport?.offsetTop??0)+(viewport?.height??window.innerHeight)&&
  box.left<(viewport?.offsetLeft??0)+(viewport?.width??window.innerWidth);
}
function useEditorVisibility(host:RefObject<HTMLElement|null>,active:boolean){
 const page=useSyncExternalStore(subscribeVisibility,visiblePage,()=>false);
 const [intersecting,setIntersecting]=useState(false);
 useEffect(()=>{
  const node=host.current;
  if(!active||!node){setIntersecting(false);return;}
  setIntersecting(inViewport(node));
  if(typeof IntersectionObserver==='undefined'){
   const inspect=()=>setIntersecting(inViewport(node));
   window.addEventListener('scroll',inspect,true);window.addEventListener('resize',inspect);
   return()=>{window.removeEventListener('scroll',inspect,true);window.removeEventListener('resize',inspect);};
  }
  const observer=new IntersectionObserver(entries=>setIntersecting(entries.some(e=>e.isIntersecting&&e.intersectionRatio>0)));
  observer.observe(node);
  return()=>observer.disconnect();
 },[active,host]);
 return active&&page&&intersecting;
}

type Options={host:RefObject<HTMLElement|null>;active:boolean;filename?:string;source:string;language:CodeLanguage;documentKey:string;context:unknown;session?:EditorSession};
export function useStaticCodeDiagnostics({host,active,filename,source,language,documentKey,context,session}:Options):StaticState{
 const visible=useEditorVisibility(host,active&&!!filename&&language!=='plaintext');
 // Optional while older gateways or transports are still in use.
 const supports=(session as (EditorSession&{supportsDiagnostics?:boolean})|undefined)?.supportsDiagnostics===true;
 const currentDoc=filename?session?.state(filename):undefined,rev=currentDoc?.rev;
 const canRun=!!session&&supports&&!!filename&&session.role==='writer'&&language!=='plaintext'&&source.length<=MAX_TEXT&&!currentDoc?.conflict;
 const acknowledged=canRun&&currentDoc?.seen===true&&currentDoc.canonical===source&&currentDoc.inflight===null&&currentDoc.pending===null;
 const key=useMemo(()=>({filename,source,language,documentKey,context,session,rev,visible,canRun,acknowledged}),
  [filename,source,language,documentKey,context,session,rev,visible,canRun,acknowledged]);
 const latest=useRef(key);latest.current=key;
 const [result,setResult]=useState<{key:typeof key;data?:StaticSnapshot}>();
 useEffect(()=>{
  if(!visible||!acknowledged||!session||!filename)return;
  const abort=new AbortController(),matches=()=>{
   const state=session.state(filename);
   return !abort.signal.aborted&&latest.current===key&&visiblePage()&&inViewport(host.current)&&
     session.role==='writer'&&state?.seen===true&&state.rev===rev&&state.canonical===source&&state.pending===null&&state.inflight===null&&!state.conflict;
  };
  const timer=window.setTimeout(()=>{
   if(!matches())return;
   void session.ask(filename,source,0,'diagnostics',undefined,abort.signal).then((payload:unknown)=>{
    if(matches())setResult({key,data:decodeStaticDiagnostics(payload,source)});
   }).catch(()=>{if(matches())setResult({key});});
  },DELAY);
  return()=>{window.clearTimeout(timer);abort.abort();};
 },[key,visible,acknowledged,session,filename,source,rev,host]);
 if(!canRun)return {phase:'unavailable'};
 if(!visible)return {phase:'hidden'};
 if(result?.key!==key)return {phase:'checking'};
 return result.data?{phase:'ready',snapshot:result.data}:{phase:'unavailable'};
}
