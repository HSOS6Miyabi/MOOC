import {useState,type ReactNode} from 'react';

export default function FileDrop({children,disabled,onFile,className='upload-box'}:{
 children:ReactNode;disabled:boolean;onFile:(file:File)=>void;className?:string;
}){
 const [active,setActive]=useState(false);
 const [error,setError]=useState('');
 return <div className={className+(active?' file-hover':'')}
  onDragOver={event=>{
   if(!event.dataTransfer.types.includes('Files'))return;
   event.preventDefault();
   event.dataTransfer.dropEffect=disabled?'none':'copy';
   setActive(!disabled);
  }}
  onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setActive(false);}}
  onDrop={event=>{
   event.preventDefault();setActive(false);
   if(disabled)return;
   const files=event.dataTransfer.files;
   if(files.length!==1){setError('请一次拖入一个文件。');return;}
   setError('');onFile(files[0]);
  }} onChangeCapture={()=>setError('')}>
  {children}
  <small className="muted">可将文件拖到此处</small>
  {error&&<p role="alert" className="error">{error}</p>}
 </div>;
}
