import {useState} from 'react';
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
createRoot(document.getElementById('root')!).render(<RunReviewFixture/>);
