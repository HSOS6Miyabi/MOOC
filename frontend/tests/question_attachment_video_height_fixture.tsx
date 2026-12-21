import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import QuestionEditor from '../src/components/QuestionEditor';
import {QuestionAttachments} from '../src/screens/Attempt';
import '../src/style.css';
import '../src/workspace-theme.css';

const attachments=[
 {id:'00000000-0000-4000-8000-000000000801',name:'fixture-video.webm',media_type:'video/webm',codec:'vp8',size:1000,preview_ready:true},
 {id:'00000000-0000-4000-8000-000000000802',name:'fixture-image.png',media_type:'image/png',size:100},
 {id:'00000000-0000-4000-8000-000000000803',name:'fixture-file.txt',media_type:'text/plain',size:5}
];
const theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light';
document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=theme;
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function Fixture(){
 const [q,setQ]=useState(()=>({id:'synthetic-question',type:'single',prompt:'Synthetic question',points:10,topics:[],difficulty:'medium',options:[{id:'A',text:'One'},{id:'B',text:'Two'}],answer:'A',attachments:structuredClone(attachments)}));
 return <main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1100px)',padding:12,margin:'0 auto'}}>
  <section className="panel" aria-label="Synthetic teacher attachment preview"><QuestionEditor value={q} classId="fixture-class" onChange={setQ} onRemove={()=>{}}/></section>
  <section className="panel" aria-label="Synthetic attempt attachment preview"><QuestionAttachments attemptId="fixture-attempt" attachments={attachments}/></section>
 </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><Fixture/></QueryClientProvider>);
