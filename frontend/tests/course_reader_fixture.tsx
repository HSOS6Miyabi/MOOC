// Isolated browser test entry. Loads the actual student Classroom and editors;
// the companion Playwright program supplies synthetic, loopback-only APIs.
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Classroom from '../src/screens/Classroom';
import LearningContent from '../src/components/LearningContent';
import PublishedCourseReader,{type PublishedCourseBlock} from '../src/components/PublishedCourseReader';
import {CurrentAvatarContext} from '../src/components/UserAvatar';
import '../src/style.css';
import '../src/workspace-theme.css';

const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function Fixture(){
 const [userId,setUserId]=useState('reader-a');
 const view=new URLSearchParams(location.search).get('completion-context');
 const classroom={id:view?'completion-'+view:'class-a',name:'本地测试教学班',description:'',archived:false,
  owner_id:view==='owner'?userId:'teacher',my_role:view==='owner'||view==='staff'?'teacher':'student'};
 return <QueryClientProvider client={client}><CurrentAvatarContext.Provider key={userId} value={{userId}}>
  <button type="button" onClick={()=>setUserId(id=>id==='reader-a'?'reader-b':'reader-a')}>切换测试账号</button>
  <main className="workspace"><Classroom classroom={classroom}
   userId={userId} admin={view==='student-admin'} onBack={()=>{}} initialTab="content"/></main>
 </CurrentAvatarContext.Provider></QueryClientProvider>;
}
const linkedImages:PublishedCourseBlock[]=[{id:'images',kind:'markdown',title:'图片限制',markdown:
 '![本地附件](/api/v1/assets/f9a9dfd0-a001-4000-8000-000000000009)\n\n'+
 '![外链教学图](https://static.example.org/course.png)\n\n'+
 '![拒绝内网图](https://192.168.0.2/image.png)\n\n'+
 '![拒绝 SVG](https://static.example.org/image.svg)\n\n'+
 '![拒绝明文图](http://static.example.org/plain.png)\n\n'+
 '[教材链接](https://static.example.org/reference)'}];
const flags=new URLSearchParams(window.location.search);
const legacyAsset='/api/v1/assets/f9a9dfd0-a001-4000-8000-000000000009';
const legacyCourse={id:'legacy-images',title:'旧正文图片',kind:'content' as const,description:'',chapter:'',
 asset_id:null,subtitle_asset_id:null,position:1,revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9,
 body_markdown:'旧正文',body_html:`<p>旧正文保留</p><img alt="站内图" src="${legacyAsset}"><img alt="站外图" src="https://static.example.org/course.png">`};
createRoot(document.getElementById('root')!).render(flags.has('legacy-images')?
 <QueryClientProvider client={client}><CurrentAvatarContext.Provider value={{userId:'reader-a'}}>
  <LearningContent course={legacyCourse} classId="class-a" collectionId={flags.get('legacy-images')==='unscoped'?undefined:'set-a'}
   allowExternalImages={flags.get('legacy-images')!=='restricted'} trackProgress={false}/>
 </CurrentAvatarContext.Provider></QueryClientProvider>:flags.has('images')?
 <PublishedCourseReader blocks={linkedImages} courseId="reader-image-test" contentRevision={1} allowDownload={false}
  {...(flags.get('images')==='allowed'?{allowExternalImages:true}:{})}/>:<Fixture/>);
