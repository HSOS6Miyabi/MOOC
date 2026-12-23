import {useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import CourseDocumentViewer from '../src/components/CourseDocumentViewer';
import JavaWindow from '../src/components/JavaWindow';
import LearningContent from '../src/components/LearningContent';
import PublishedCourseReader,{type PublishedCourseBlock} from '../src/components/PublishedCourseReader';
import {ResizableCourseVideo} from '../src/components/EmbeddedViewportResize';
import {CurrentAvatarContext} from '../src/components/UserAvatar';
import '../src/style.css';
import '../src/workspace-theme.css';

const flags=new URLSearchParams(location.search);
document.documentElement.dataset.themeSurface='workspace';
document.documentElement.dataset.theme=flags.get('theme')==='dark'?'dark':'light';
const course={id:'height-doc',title:'合成文档阅读',kind:'document' as const,description:'',chapter:'预习',
 asset_id:'height-doc-asset',subtitle_asset_id:null,position:1,revision:1,content_revision:1,
 reading_seconds:flags.has('positive')?120:0,completion_ratio:.9,body_markdown:'',body_html:'<p>普通正文保留流式布局。</p>'};

const activityCourse={...course,id:'height-activity',title:'合成阅读活动',kind:'content' as const,asset_id:null,
 body_html:Array.from({length:175},(_,i)=>'<p>合成活动正文 '+i+'</p>').join('')};

const prose:PublishedCourseBlock[]=[{id:'synthetic-prose',kind:'markdown',title:'合成正文',
 markdown:['段落起点','','[脚注](/tests/fixtures/pdfjs-preview-sample.pdf)','','| 栏目 | 教学内容 |','| --- | --- |',
  ...Array.from({length:22},(_,i)=>'| 第 '+(i+1)+' 行 | 合成表格内容 |'),'','```text','NO_EXECUTION','```','','末行正文'].join('\n')
 }];

function SyntheticVideo(){
 const video=useRef<HTMLVideoElement>(null);
 useEffect(()=>{
  const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
  const context=canvas.getContext('2d')!;
  context.fillStyle='#183652';context.fillRect(0,0,320,180);
  context.fillStyle='#cadff3';context.fillRect(20,20,280,140);
  context.fillStyle='#183652';context.font='20px sans-serif';context.fillText('Synthetic 16:9 video',45,95);
  const stream=canvas.captureStream(2);
  if(video.current){video.current.srcObject=stream;void video.current.play().catch(()=>{});}
  return()=>stream.getTracks().forEach(track=>track.stop());
 },[]);
 return <ResizableCourseVideo label="调整合成视频高度"><video ref={video} className="course-video" controls muted playsInline aria-label="合成宽屏视频"/></ResizableCourseVideo>;
}
createRoot(document.getElementById('root')!).render(<CurrentAvatarContext.Provider value={{userId:'height-fixture'}}>
 <main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1200px)',padding:'12px',margin:'0 auto'}}>
  <LearningContent course={flags.has('activity')?activityCourse:course} classId="height-class" allowDownload={!flags.has('restricted')} trackProgress={!flags.has('untracked')}/>
  {flags.has('activity')?<p style={{minHeight:720}}>正文后的普通页面内容</p>:<>
  <section className="panel" aria-label="合成PPT预览"><h2>合成PPT预览</h2>
   <CourseDocumentViewer kind="ppt" title="合成PPT" src="/api/v1/assets/height-ppt" previewSrc="/tests/fixtures/pdfjs-preview-sample.pdf"/>
  </section>
  <PublishedCourseReader blocks={prose} courseId="height-prose" contentRevision={1} allowDownload={false}/>
  <section className="panel" aria-label="合成视频"><h2>合成视频</h2><SyntheticVideo/></section>
  <section className="panel" aria-label="合成程序窗口截图"><JavaWindow png='iVBORw0KGgoAAAANSUhEUgAAAoAAAAFoCAIAAABIUN0GAAAIE0lEQVR4nO3VQQ3CAAAEwcpACUKQXRN4QEEfeOimuUlGwP72eL0/AMDNjrwAAAYZMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABB46oDP7w8A/vIrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrGTAAi/IrDQ0YAB7NgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoDABXoyWgkuslBcAAAAAElFTkSuQmCC'/></section>
  <section aria-label="无效程序截图"><JavaWindow png="https://example.invalid/no.png"/></section>
  <section aria-label="不能解码的程序截图"><JavaWindow png="iVBORw0KGgo="/></section>
  </>}
 </main>
</CurrentAvatarContext.Provider>);