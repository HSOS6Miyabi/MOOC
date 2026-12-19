import {useSyncExternalStore} from 'react';

export type ThemeMode='light'|'dark'|'system';
type ResolvedTheme=Exclude<ThemeMode,'system'>;
type ThemeSnapshot={mode:ThemeMode;resolved:ResolvedTheme};
const storageKey='smartcourse.theme.mode';
const workspaceKey='smartcourse.theme.workspace';
const serverSnapshot:ThemeSnapshot={mode:'system',resolved:'light'};
let state=serverSnapshot;
let initialized=false;
let system:MediaQueryList|undefined;
const subscribers=new Set<()=>void>();

function readMode(value:string|null):ThemeMode{
 return value==='dark'||value==='light'?value:'system';
}
function updateMeta(){
 const root=document.documentElement;
 if(root.dataset.themeSurface==='workspace'){
  const background=window.getComputedStyle(root).backgroundColor;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',background);
 }
}
function publish(mode:ThemeMode){
 const resolved=mode==='system'?(system?.matches?'dark':'light'):mode;
 const root=document.documentElement;
 root.dataset.themeMode=mode;
 root.dataset.theme=resolved;
 updateMeta();
 if(state.mode===mode&&state.resolved===resolved)return;
 state={mode,resolved};
 for(const notify of subscribers)notify();
}
function initialize(){
 if(initialized||typeof window==='undefined')return;
 initialized=true;
 if(typeof window.matchMedia==='function')system=window.matchMedia('(prefers-color-scheme: dark)');
 let saved:ThemeMode='system';
 try{saved=readMode(window.localStorage.getItem(storageKey));}catch{/* blocked browser storage */}
 publish(saved);
 system?.addEventListener('change',()=>{if(state.mode==='system')publish('system');});
 window.addEventListener('storage',event=>{
  if(event.key!==storageKey&&event.key!==null)return;
  try{if(event.storageArea===window.localStorage)publish(readMode(event.newValue));}catch{/* blocked browser storage */}
 });
}
function subscribe(notify:()=>void){
 initialize();
 subscribers.add(notify);
 return()=>{subscribers.delete(notify);};
}
function snapshot(){initialize();return state;}
export function useWorkspaceTheme(){return useSyncExternalStore(subscribe,snapshot,()=>serverSnapshot);}
export function setWorkspaceTheme(mode:ThemeMode){
 initialize();
 try{window.localStorage.setItem(storageKey,mode);}catch{/* per-tab preference still works */}
 publish(mode);
}
export function setWorkspaceThemeSurface(workspace:boolean){
 initialize();
 const root=document.documentElement;
 if(workspace){
  root.dataset.themeSurface='workspace';
  try{window.sessionStorage.setItem(workspaceKey,'1');}catch{/* no initial surface hint */}
  updateMeta();
 }else{
  delete root.dataset.themeSurface;
  try{window.sessionStorage.removeItem(workspaceKey);}catch{/* no initial surface hint */}
 }
}
