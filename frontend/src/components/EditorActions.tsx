import {createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {editorKeyboardTarget,editorPointerTextTarget} from '../lib/editorTextTarget';

export const EditorPolicy=createContext({clipboardRestricted:false,browserRestricted:false});
export type EditorCommands={selectAll:()=>void;selection:()=>string;location:()=>unknown;replace:(text:string)=>void;focus:()=>void;showSignature?:()=>void};
type Props={commands:RefObject<EditorCommands|null>;readOnly:boolean;documentKey:string;children:ReactNode};
export function EditorActions({commands,readOnly,documentKey,children}:Props){
 const {clipboardRestricted,browserRestricted}=useContext(EditorPolicy);
 const actionLabel=readOnly?(clipboardRestricted?'查看操作':'查看与复制'):'编辑操作';
 const [at,setAt]=useState<{x:number;y:number}|null>(null),[notice,setNotice]=useState('');
 const host=useRef<HTMLDivElement>(null),menu=useRef<HTMLDivElement>(null);
 const latest=useRef({clipboardRestricted,browserRestricted,readOnly,documentKey});
 latest.current={clipboardRestricted,browserRestricted,readOnly,documentKey};
 useLayoutEffect(()=>{setAt(null);setNotice('');},[documentKey,readOnly,clipboardRestricted,browserRestricted]);
 useLayoutEffect(()=>{if(at)menu.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});},[at]);
 useEffect(()=>{
  if(!at)return;
  const outside=(e:Event)=>{if(!menu.current?.contains(e.target as Node))setAt(null);};
  const hide=()=>setAt(null);
  document.addEventListener('pointerdown',outside,true);window.addEventListener('resize',hide);window.addEventListener('scroll',hide,true);
  return()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',hide);window.removeEventListener('scroll',hide,true);};
 },[at]);
 function open(x:number,y:number){if(browserRestricted||!commands.current)return;setNotice('');setAt({x:Math.max(4,Math.min(x,window.innerWidth-145)),y:Math.max(4,Math.min(y,window.innerHeight-146))});}
 async function run(action:'select'|'copy'|'paste'){
  const editor=commands.current,policy=latest.current;
  setAt(null);if(!editor||policy.browserRestricted)return;
  editor.focus();
  if(action==='select'){editor.selectAll();return;}
  if(policy.clipboardRestricted||(action==='paste'&&policy.readOnly))return;
  try{
   if(action==='copy'){const text=editor.selection();if(text)await navigator.clipboard.writeText(text);return;}
   const location=editor.location(),text=await navigator.clipboard.readText();
   const current=latest.current;
   if(editor!==commands.current||current.readOnly||current.documentKey!==policy.documentKey||current.clipboardRestricted||current.browserRestricted||editor.location()!==location||!host.current?.contains(document.activeElement))return;
   if(text)editor.replace(text);
  }catch{if(host.current)setNotice('浏览器未允许访问剪贴板，请使用系统复制或粘贴快捷键。');}
 }
 return <div className="code-command-surface" ref={host} onContextMenuCapture={e=>{
  if(e.defaultPrevented||browserRestricted||!commands.current||!editorPointerTextTarget(e.target))return;
  e.preventDefault();e.stopPropagation();open(e.clientX,e.clientY);
 }} onKeyDownCapture={e=>{
  const menuKey=e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10');
  if(!menuKey||e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||browserRestricted||at||!commands.current||
     !editorKeyboardTarget(e)||!host.current)return;
  e.preventDefault();e.stopPropagation();const r=host.current.getBoundingClientRect();open(r.left+12,Math.max(0,r.top)+12);
 }}>
 {children}
 {!browserRestricted&&<button type="button" className="editor-more" aria-label={actionLabel} aria-expanded={!!at} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();if(at)setAt(null);else open(r.left,r.bottom);}}>{actionLabel}</button>}
 {at&&!browserRestricted&&<div className="editor-action-menu" ref={menu} role="group" aria-label={readOnly?actionLabel+'菜单':'编辑菜单'} style={{left:at.x,top:at.y}} onKeyDown={e=>{
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setAt(null);commands.current?.focus();}
  if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();const buttons=Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));const i=buttons.indexOf(document.activeElement as HTMLButtonElement);buttons[(i+buttons.length+(e.key==='ArrowDown'?1:-1))%buttons.length]?.focus();}
 }} onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))setAt(null);}}>
 <button type="button" onClick={()=>void run('select')}>全选</button>
 <button type="button" disabled={clipboardRestricted||!commands.current?.selection()} onClick={()=>void run('copy')}>复制</button>
 <button type="button" disabled={clipboardRestricted||readOnly} onClick={()=>void run('paste')}>粘贴</button>
 </div>}
 {notice&&<small role="status">{notice}</small>}
 </div>;
}
