import {memo,useCallback,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {FileCode,Plus,X} from 'lucide-react';
import CodeEditor from './CodeEditor';
import {ErrorMessage} from './ui';

export type JavaFile={name:string;content:string};
type Props={
 files:JavaFile[];
 onChange:(files:JavaFile[])=>void;
 readOnly?:boolean;
 allowRename?:boolean;
 allowEmpty?:boolean;
 limit?:number;
 active?:boolean;
 onActivate?:()=>void;
 onDeactivate?:()=>void;
 editorLabel?:string;
 filenameLabel?:string;
 addLabel?:string;
 createFile?:(files:JavaFile[])=>JavaFile;
 extraActions?:ReactNode;
};
function validName(name:string){
 return name.endsWith('.java')&&new TextEncoder().encode(name).length<=240&&name.split('/').every(part=>part!=='.'&&part!=='..'&&/^[\p{L}\p{N}._$-]+$/u.test(part));
}
export function uniqueJavaFile(files:JavaFile[],preferred:string,makeContent:(name:string)=>string):JavaFile{
 const stem=preferred.replace(/\.java$/,'');
 let name=stem+'.java',suffix=2;
 while(files.some(file=>file.name===name)){name=stem+suffix+'.java';suffix++;}
 return {name,content:makeContent(name)};
}
export default memo(function JavaFileWorkspace({files,onChange,readOnly=false,allowRename=false,allowEmpty=false,limit=50,active=true,onActivate,onDeactivate,editorLabel='Java 源代码编辑器',filenameLabel='Java 文件名',addLabel='添加文件',createFile,extraActions}:Props){
 const [selected,setSelected]=useState(0),[newName,setNewName]=useState(''),[error,setError]=useState(''),[removed,setRemoved]=useState<{file:JavaFile;index:number}[]>([]);
 const index=Math.min(selected,Math.max(0,files.length-1)),file=files[index];
 const publicType=file?.content.match(/^\s*public\s+(?:(?:abstract|final|sealed|strictfp|non-sealed)\s+)*(?:class|interface|enum|record)\s+([\p{L}_$][\p{L}\p{N}_$]*)/mu)?.[1];
 const suggestedName=publicType&&file.name.slice(0,file.name.lastIndexOf('/')+1)+publicType+'.java';
 const tabStrip=useRef<HTMLDivElement>(null);
 const selectedTab=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const strip=tabStrip.current,tab=selectedTab.current;
  if(!strip||!tab)return;
  const reveal=()=>{
   const area=strip.getBoundingClientRect(),bounds=tab.getBoundingClientRect();
   if(bounds.left<area.left)strip.scrollLeft+=bounds.left-area.left;
   else if(bounds.right>area.right)strip.scrollLeft+=bounds.right-area.right;
  };
  reveal();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(reveal);
  observer.observe(strip);
  return()=>observer.disconnect();
 },[active,index,file?.name,files.length]);
 const current=useRef({files,index,onChange});
 current.current={files,index,onChange};
 const updateContent=useCallback((content:string)=>{
  const {files,index,onChange}=current.current;
  if(files[index]?.content===content)return;
  onChange(files.map((file,i)=>i===index?{...file,content}:file));
 },[]);
 function add(){
  if(readOnly||files.length>=limit)return;
  const next=createFile?createFile(files):{name:newName.trim(),content:''};
  if(!validName(next.name)||files.some(file=>file.name===next.name)){setError('请输入有效且未使用的 .java 文件路径。');return;}
  setError('');onChange([...files,next]);setSelected(files.length);setNewName('');onActivate?.();
 }
 function remove(i:number){
  if(readOnly||(!allowEmpty&&files.length<=1)||!files[i])return;
  if(files[i].content.trim()&&!window.confirm('确定移除源码文件“'+files[i].name+'”？其中的代码将被删除。'))return;
  setRemoved(previous=>[...previous,{file:files[i],index:i}]);onChange(files.filter((_,n)=>n!==i));
  setSelected(index>i?index-1:Math.min(index,Math.max(0,files.length-2)));
  setError('');
 }
 return <div className="java-file-workspace" data-file-count={files.length}>
  <ErrorMessage message={error}/>{removed.length>0&&!readOnly&&<div className="notice section-actions" role="status"><span>已移除 {removed.at(-1)!.file.name}</span><button type="button" className="text-button" disabled={files.length>=limit||files.some(file=>file.name===removed.at(-1)!.file.name)} onClick={()=>{const item=removed.at(-1)!;const next=[...files];next.splice(Math.min(item.index,next.length),0,item.file);onChange(next);setSelected(Math.min(item.index,files.length));setRemoved(previous=>previous.slice(0,-1));}}>撤销移除</button></div>}
  {active&&file&&<>
   <div className="code-tabs" ref={tabStrip} role="group" aria-label="Java 文件">
    {files.map((item,i)=><div key={i} ref={index===i?selectedTab:undefined} className={index===i?'selected':''}>
     <button type="button" aria-pressed={index===i} title={item.name} onClick={()=>setSelected(i)}><FileCode size={14}/><span>{item.name||'未命名.java'}</span></button>
     {!readOnly&&(allowEmpty||files.length>1)&&<button type="button" aria-label={'移除'+item.name} onClick={()=>remove(i)}><X size={13}/></button>}
    </div>)}
   </div>
   {allowRename&&!readOnly&&<label className="java-filename">{filenameLabel}<input value={file.name} required onChange={event=>onChange(files.map((item,i)=>i===index?{...item,name:event.target.value}:item))}/></label>}
   {!readOnly&&suggestedName&&suggestedName!==file.name&&validName(suggestedName)&&<div className="notice">
    公开类型 {publicType} 应保存在 {suggestedName} 中。
    {!files.some(item=>item.name===suggestedName)&&<button type="button" className="text-button" onClick={()=>onChange(files.map((item,i)=>i===index?{...item,name:suggestedName}:item))}>修正文件名</button>}
   </div>}
   <CodeEditor documentKey={index+':'+file.name} value={file.content} onChange={updateContent} readOnly={readOnly} label={editorLabel}/>
   {onDeactivate&&<button type="button" className="text-button java-close-editor" onClick={onDeactivate}>收起代码编辑器</button>}
  </>}
  {!active&&files.length>0&&<button type="button" className="secondary" onClick={onActivate}>编辑源码（{files.length} 个文件）</button>}
  {active&&!file&&<p className="muted">{readOnly?'未提交代码。':'尚未添加源码文件。'}</p>}
  {!readOnly&&<div className="inline-form code-file-form">
   {!createFile&&<input aria-label="新文件名" placeholder="新文件名，例如 Helper.java" value={newName} onChange={event=>setNewName(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();add();}}}/>}
   <button type="button" className="secondary" disabled={files.length>=limit} onClick={add}><Plus size={15}/>{addLabel}</button>
   {extraActions}
  </div>}
 </div>;
});
