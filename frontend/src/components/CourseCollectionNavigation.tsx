import {useEffect,useMemo,useRef,useState} from 'react';
import {Folder,FileText} from 'lucide-react';
import type {Course} from '../lib/api';
import './course-collection-navigation.css';

type Props={
 kind:'course'|'resource';items:readonly Course[];selectedId?:string;loading?:boolean;
 onSelect:(item:Course)=>void;onDirectoryChange:()=>boolean;
};
type FolderNode={label:string;path:string;entries:FolderEntry[]};
type FolderEntry={kind:'folder';folder:FolderNode}|{kind:'item';item:Course};

function pathParts(value:string){return value.split('/').map(part=>part.trim()).filter(part=>part&&part!=='.'&&part!=='..');}
function resourceIndex(items:readonly Course[]){
 const root:FolderNode={label:'根目录',path:'',entries:[]};
 const folders=new Map<string,FolderNode>([['',root]]),itemPaths=new Map<string,string>();
 for(const item of items){
  let folder=root;
  for(const part of pathParts(item.chapter||'')){
   const path=folder.path?folder.path+'/'+part:part;
   let child=folders.get(path);
   if(!child){
    child={label:part,path,entries:[]};folders.set(path,child);folder.entries.push({kind:'folder',folder:child});
   }
   folder=child;
  }
  folder.entries.push({kind:'item',item});itemPaths.set(item.id,folder.path);
 }
 return {root,folders,itemPaths};
}

export default function CourseCollectionNavigation(props:Props){
 return props.kind==='resource'?<ResourceDirectories {...props}/>:<CourseChapters {...props}/>;
}

function CourseChapters({items,selectedId,loading,onSelect}:Props){
 // Contiguous groups retain the authoritative sequence even if the server
 // interleaves the same chapter at different positions.
 const chapters:{title:string;items:Course[]}[]=[];
 for(const item of items){
  const title=item.chapter||'未分章节',recent=chapters.at(-1);
  if(recent?.title===title)recent.items.push(item);else chapters.push({title,items:[item]});
 }
 return <nav className="course-list course-chapter-index" aria-label="课程章节">
  {chapters.map((chapter,i)=><section key={i} className="course-chapter-group">
   <h2>{chapter.title}</h2>
   <div className="course-chapter-entries">{chapter.items.map(item=><button key={item.id} type="button"
    aria-current={selectedId===item.id?'page':undefined} className={selectedId===item.id?'selected':''} onClick={()=>onSelect(item)}>
    <small className="course-nav-sr-only">{chapter.title}</small><span>{item.title}</span>
   </button>)}</div>
  </section>)}
  {loading?<p role="status" className="muted">正在读取课程与资料…</p>:chapters.length===0?<p className="muted">暂无课程章节</p>:null}
 </nav>;
}

function ResourceDirectories({items,selectedId,loading,onSelect,onDirectoryChange}:Props){
 const index=useMemo(()=>resourceIndex(items),[items]);
 const selectedPath=selectedId?index.itemPaths.get(selectedId):undefined;
 const [location,setLocation]=useState(selectedPath??'');
 const listing=useRef<HTMLHeadingElement>(null);
 const open=index.folders.get(location)??index.root;
 // Existing item URLs still work: opening a deep-linked resource activates
 // its parent folder without introducing a different URL format.
 useEffect(()=>{if(selectedPath!==undefined)setLocation(selectedPath);},[selectedPath]);
 function browse(path:string){
  if(path===open.path||!onDirectoryChange())return;
  const origin=document.activeElement;setLocation(path);requestAnimationFrame(()=>{if(document.activeElement===origin||document.activeElement===document.body)listing.current?.focus({preventScroll:true});});
 }
 const parts=pathParts(open.path);
 return <nav className="course-list course-resource-index" aria-label="资料目录">
  <h2 ref={listing} tabIndex={-1}>{open.label}</h2>
  {parts.length>0&&<ol aria-label="当前目录路径" className="course-directory-path">
   <li><button type="button" onClick={()=>browse('')}>根目录</button></li>
   {parts.map((part,i)=><li key={i}>{i===parts.length-1?<span aria-current="location">{part}</span>:
    <button type="button" onClick={()=>browse(parts.slice(0,i+1).join('/'))}>{part}</button>}</li>)}
  </ol>}
  <ul className="course-directory-entries">{open.entries.map(entry=>entry.kind==='folder'?
   <li key={'folder:'+entry.folder.path}><button type="button" className="course-resource-folder"
    aria-label={'打开目录 '+entry.folder.label} onClick={()=>browse(entry.folder.path)}><Folder size={17} aria-hidden="true"/><span>{entry.folder.label}</span></button></li>:
   <li key={'resource:'+entry.item.id}><button type="button" className={selectedId===entry.item.id?'selected':''}
    aria-current={selectedId===entry.item.id?'page':undefined} onClick={()=>onSelect(entry.item)}><FileText size={16} aria-hidden="true"/><span>{entry.item.title}</span></button></li>)}</ul>
  {loading?<p role="status" className="muted">正在读取资料目录…</p>:open.entries.length===0?<p className="muted">此目录暂无资料</p>:null}
 </nav>;
}
