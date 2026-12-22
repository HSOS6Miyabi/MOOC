import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Chart from '../src/components/Chart';
import PublishedCourseReader,{type PublishedCourseBlock} from '../src/components/PublishedCourseReader';
import '../src/style.css';
import '../src/workspace-theme.css';

const image='00000000-0000-4000-8000-000000000821';
const video='00000000-0000-4000-8000-000000000822';
const markdown=[
 '合成正文起点',
 '',
 '![合成插图](/api/v1/assets/'+image+')',
 '',
 '| 序号 | 内容 |',
 '| --- | --- |',
 ...Array.from({length:22},(_,i)=>'| '+(i+1)+' | 合成表格项目 |'),
 '',
 '合成正文末行',
].join('\n');
const blocks:PublishedCourseBlock[]=[
 {id:'height-prose',title:'合成图文',kind:'markdown',markdown},
 {id:'height-video',title:'合成课程视频',kind:'video',asset_id:video},
];
function App(){
 const [refresh,setRefresh]=useState(0);
 return <main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1200px)',padding:'12px',margin:'0 auto'}}>
  <button type="button" onClick={()=>setRefresh(r=>r+1)}>刷新合成图表</button><output>{refresh}</output>
  <div className="panel"><Chart label="合成访问次数图表" option={{animation:false,xAxis:{type:'category',data:['一','二','三']},yAxis:{type:'value'},series:[{type:'bar',data:[2,5,3+refresh]}]}}/></div>
  <PublishedCourseReader blocks={blocks} courseId="ordinary-height-fixture" contentRevision={1} allowDownload={false} allowExternalImages={false}/>
 </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
