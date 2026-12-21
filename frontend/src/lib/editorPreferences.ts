import {useSyncExternalStore} from 'react';

export const EDITOR_PREFERENCES_KEY='smartcourse.editor.display.v1';
const SYSTEM='ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
export const EDITOR_FONTS={
 system:{label:'系统等宽',css:SYSTEM},
 'jetbrains-mono':{label:'JetBrains Mono',css:'"JetBrains Mono", '+SYSTEM},
 consolas:{label:'Consolas',css:'Consolas, '+SYSTEM},
 'cascadia-code':{label:'Cascadia Code',css:'"Cascadia Code", '+SYSTEM},
} as const;
export const EDITOR_THEMES={site:'跟随全站', 'kenvix-dark':'深色',light:'浅色'} as const;
export type EditorThemeMode=keyof typeof EDITOR_THEMES;
export type EditorPreferences={fontFamily:keyof typeof EDITOR_FONTS;fontSize:number;theme:EditorThemeMode;autoCompletion:boolean;autoSignature:boolean;autoDocumentation:boolean};
export const FONT_MIN=12,FONT_MAX=36;
export const DEFAULT_EDITOR_PREFERENCES:Readonly<EditorPreferences>=Object.freeze({fontFamily:'system',fontSize:14,theme:'site',autoCompletion:true,autoSignature:true,autoDocumentation:true});

function allowed<T extends object>(choices:T,value:unknown):value is Extract<keyof T,string>{
 return typeof value==='string'&&Object.hasOwn(choices,value);
}
export function parseEditorPreferences(raw:string|null):Readonly<EditorPreferences>{
 if(!raw)return DEFAULT_EDITOR_PREFERENCES;
 try{
  const obj:unknown=JSON.parse(raw);
  if(!obj||typeof obj!=='object'||Array.isArray(obj))return DEFAULT_EDITOR_PREFERENCES;
  const data=obj as Record<string,unknown>;
  const {fontFamily,fontSize,theme,autoCompletion,autoSignature,autoDocumentation}=data;
  return {
   fontFamily:allowed(EDITOR_FONTS,fontFamily)?fontFamily:DEFAULT_EDITOR_PREFERENCES.fontFamily,
   fontSize:typeof fontSize==='number'&&Number.isInteger(fontSize)&&fontSize>=FONT_MIN&&fontSize<=FONT_MAX
    ?fontSize:DEFAULT_EDITOR_PREFERENCES.fontSize,
   theme:allowed(EDITOR_THEMES,theme)?theme:DEFAULT_EDITOR_PREFERENCES.theme,
   autoCompletion:autoCompletion!==false,
   autoSignature:autoSignature!==false,
   autoDocumentation:autoDocumentation!==false,
  };
 }catch{return DEFAULT_EDITOR_PREFERENCES;}
}
const listeners=new Set<()=>void>();
let cached:Readonly<EditorPreferences>|undefined;
function snapshot(){
 if(!cached){
  try{cached=parseEditorPreferences(window.localStorage.getItem(EDITOR_PREFERENCES_KEY));}
  catch{cached=DEFAULT_EDITOR_PREFERENCES;}
 }
 return cached;
}
function publish(next:Readonly<EditorPreferences>){
 const prior=snapshot();
 if(prior.fontFamily===next.fontFamily&&prior.fontSize===next.fontSize&&prior.theme===next.theme&&
    prior.autoCompletion===next.autoCompletion&&prior.autoSignature===next.autoSignature&&prior.autoDocumentation===next.autoDocumentation)return;
 cached=next;
 listeners.forEach(update=>update());
}
function synchronize(event:StorageEvent){
 if(event.key!==null&&event.key!==EDITOR_PREFERENCES_KEY)return;
 try{if(event.storageArea!==window.localStorage)return;}
 catch{return;}
 publish(parseEditorPreferences(event.newValue));
}
function subscribe(update:()=>void){
 if(listeners.size===0)window.addEventListener('storage',synchronize);
 listeners.add(update);
 return()=>{
  listeners.delete(update);
  if(listeners.size===0){
   window.removeEventListener('storage',synchronize);
   // Re-read if the first editor appears after an interval without an editor open.
   cached=undefined;
  }
 };
}
export function useEditorPreferences(){
 return useSyncExternalStore(subscribe,snapshot,()=>DEFAULT_EDITOR_PREFERENCES);
}
export function saveEditorPreferences(change:Partial<EditorPreferences>):boolean{
 const next=parseEditorPreferences(JSON.stringify({...snapshot(),...change}));
 publish(next);
 try{window.localStorage.setItem(EDITOR_PREFERENCES_KEY,JSON.stringify(next));return true;}
 catch{return false;}
}
