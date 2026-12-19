import {lazy,Suspense,useState} from 'react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {createRoot} from 'react-dom/client';
import JavaAnswer from '../src/components/JavaAnswer';
import type {JavaFile} from '../src/components/JavaFileWorkspace';
import '../src/style.css';

const mode=new URLSearchParams(location.search).get('mode')==='junit'?'junit':'stdio';
const samples=Array.from({length:4},(_,i)=>({input:'sample-'+(i+1)+'\n'+'input line\n'.repeat(90),expected:'expected-'+(i+1)+'\n'+'output line\n'.repeat(90)}));
function RunReviewFixture(){
 const [value,setValue]=useState<{files:JavaFile[]}|null>(null);
 return <main style={{maxWidth:1000,margin:'16px auto',padding:'0 12px'}}>
  <JavaAnswer attemptId="layout-assessment" trialRevision={1} question={{id:'q1',entrypoint:'Main',judge_mode:mode,samples}}
   value={value} allowImport={false} onChange={(_,next)=>setValue(next)}/>
 </main>;
}
const QuestionEditor=lazy(()=>import('../src/components/QuestionEditor'));
const query=new QueryClient({defaultOptions:{queries:{retry:false}}});
function QuestionEditorFixture(){
 const [question,setQuestion]=useState({id:'q1',type:'java',language:'java',prompt:'本地教师编程题',points:10,
  entrypoint:'pkg.Main',judge_mode:'junit',jdk_target:21,starter_files:[],dependencies:[],junit:[],junit_classes:[],junit_weights:{}});
 return <main style={{maxWidth:1000,margin:'16px auto',padding:'0 12px'}}>
  <QueryClientProvider client={query}><Suspense><QuestionEditor value={question} onChange={setQuestion} onRemove={()=>{}}/></Suspense></QueryClientProvider>
  <pre hidden data-testid="question-fixture">{JSON.stringify(question)}</pre>
 </main>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('author')?<QuestionEditorFixture/>:<RunReviewFixture/>);
