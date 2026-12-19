import {useEffect,useMemo,useRef,useState} from 'react';
import type {EditorThemeMode} from './editorPreferences';
import type {EditorSession} from './editorSession';
import {decodeSemanticCodeTokens,editorLf,MAX_CODE_COLOR_CHARS,mergeCodeTokens,syntaxCodeTokens,type CodeLanguage,type CodeToken} from './codeTokenRoles';
import {codeTokensForDocument} from './codeTokenCarry';
import './codeTokenColors.css';

const NONE:CodeToken[]=[];
export function useCodeTokenColors(language:CodeLanguage,source:string,documentKey:string,session?:EditorSession,filename?:string){
 const text=useMemo(()=>editorLf(source),[source]);
 const key=useMemo(()=>({text,language,documentKey,filename}),[text,language,documentKey,filename]);
 const [local,setLocal]=useState<{key:typeof key;tokens:CodeToken[]}>();
 const [server,setServer]=useState<{key:typeof key;session:EditorSession;tokens:CodeToken[]}>();
 const role=session?.role;
 const current=useRef({key,session});
 current.current={key,session};
 useEffect(()=>{
  if(language==='plaintext'||text.length>MAX_CODE_COLOR_CHARS)return;
  const idle=window.setTimeout(()=>{try{setLocal({key,tokens:syntaxCodeTokens(language,text)});}catch{setLocal({key,tokens:NONE});}},65);
  return()=>window.clearTimeout(idle);
 },[key,language,text]);
 useEffect(()=>{
  if(!session||!filename||language==='plaintext'||text.length>MAX_CODE_COLOR_CHARS)return;
  const controller=new AbortController();
  let active=true;
  const timer=window.setTimeout(async ()=>{
   if(!active||current.current.key!==key||current.current.session!==session||session.role!=='writer')return;
   try{
    const payload:unknown=await session.ask(filename,source,0,'semanticTokens',undefined,controller.signal);
    if(!active||controller.signal.aborted||current.current.key!==key||current.current.session!==session||session.role!=='writer')return;
    const tokens=decodeSemanticCodeTokens(payload,text);
    if(tokens)setServer({key,session,tokens});
   }catch{/* grammar coloring remains available */}
  },750);
  return()=>{active=false;window.clearTimeout(timer);controller.abort();};
 },[key,session,filename,source,language,text,role]);
 return useMemo(()=>mergeCodeTokens(codeTokensForDocument(local,key),
  role==='writer'&&server&&server.session===session?codeTokensForDocument(server,key):NONE),
 [key,local,server,session,role]);
}
type Scheme='dark'|'light';
function activeScheme():Scheme{
 const html=document.documentElement;
 const attr=html.getAttribute('data-theme')??html.getAttribute('data-color-scheme')??'';
 if(attr==='light'||attr==='dark')return attr;
 if(html.classList.contains('dark'))return 'dark';
 if(html.classList.contains('light'))return 'light';
 return window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
}
export function useCodeColorScheme(mode:EditorThemeMode='site'){
 const [scheme,setScheme]=useState<Scheme>(activeScheme);
 useEffect(()=>{
  const observe=()=>setScheme(activeScheme());
  const media=window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change',observe);
  const observer=new MutationObserver(observe);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['class','data-theme','data-color-scheme']});
  return()=>{media.removeEventListener('change',observe);observer.disconnect();};
 },[]);
 return mode==='site'?scheme:mode==='kenvix-dark'?'dark':'light';
}
