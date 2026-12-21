import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useState} from 'react';
import QuestionEditor,{newQuestion} from '../src/components/QuestionEditor';
import '../src/style.css';
import '../src/workspace-theme.css';
const query=new URLSearchParams(location.search);
const language=query.get('language')||'java';
document.documentElement.dataset.themeSurface='workspace';
document.documentElement.dataset.theme=query.get('theme')==='dark'?'dark':'light';
const snapshot=(q:any)=>JSON.parse(JSON.stringify(q));
const initial={...newQuestion('java'),prompt:'合成教师编辑题目',language,entrypoint:language==='python'?'main.py':language==='kotlin'?'MainKt':'Main'};
const qa={value:snapshot(initial),changes:0};
Object.assign(window,{starterQa:qa});
function Fixture(){const [q,setQ]=useState(initial);return <main className="workspace"><QuestionEditor draftMode value={q} onChange={next=>{qa.value=snapshot(next);qa.changes++;setQ(next)}} onRemove={()=>{}}/></main>}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><Fixture/></QueryClientProvider>);