import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import LearningContent from '../src/components/LearningContent';
import PublishedCourseReader,{type PublishedCourseBlock} from '../src/components/PublishedCourseReader';
import '../src/style.css';
import '../src/workspace-theme.css';

const id=(n:number)=>'6e0f2a10-831a-41ce-810b-'+String(n).padStart(12,'0');
const mimeTypes=['PPTX','旧 PPT','普通 PDF','Word','未转换 PPTX','非 PPT MIME','损坏 PDF'];
const blocks:PublishedCourseBlock[]=mimeTypes.map((title,i)=>({kind:'document',asset_id:id(i+1),id:'document-'+(i+1),title}));
const query=new URLSearchParams(location.search);

function Fixture(){
 const shell=useRef<HTMLElement>(null),legacyPDF=query.get('legacy')==='pdf';
 const [allowed,setAllowed]=useState(true);
 useEffect(()=>{
  const revoke=()=>setAllowed(false);
  window.addEventListener('test-document-revoked',revoke);
  return()=>window.removeEventListener('test-document-revoked',revoke);
 },[]);
 return <main><section ref={shell} id="ordinary-preview-shell" style={{overflow:'auto',background:'white'}}>
  <button type="button" onClick={()=>void shell.current?.requestFullscreen()}>普通查看器全屏</button>
  {allowed&&(query.has('legacy')?<LearningContent trackProgress={false} allowDownload={query.has('download')} classId="synthetic-class"
   course={{id:'legacy-ppt',kind:'document',title:legacyPDF?'旧课程正文 PDF':'旧课程正文 PPTX',chapter:'',description:'',position:1,
    asset_id:id(legacyPDF?3:1),subtitle_asset_id:null,revision:1,content_revision:1,reading_seconds:20,completion_ratio:.9,body_markdown:'',body_html:''}}/>:
   <PublishedCourseReader blocks={query.has('direct-only')?blocks.filter(block=>block.id==='document-3'||block.id==='document-7'):blocks} courseId="converted-slides" contentRevision={1} allowDownload={query.has('download')}/>)}
 </section></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
