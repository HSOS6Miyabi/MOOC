import {lazy,Suspense,useEffect,useState} from 'react';
const Desktop=lazy(()=>import('./DesktopCodeEditor'));
const Mobile=lazy(()=>import('./MobileCodeEditor'));
export type CodeEditorProps={value:string;onChange:(value:string)=>void;readOnly?:boolean;height?:number};
export default function CodeEditor(props:CodeEditorProps){
 const [mobile,setMobile]=useState(()=>matchMedia('(max-width:767px), (pointer:coarse)').matches);
 useEffect(()=>{const media=matchMedia('(max-width:767px), (pointer:coarse)');const change=()=>setMobile(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
 return <Suspense fallback={<div className="code-loading">正在加载代码编辑器…</div>}>{mobile?<Mobile {...props}/>:<Desktop {...props}/>}</Suspense>;
}
