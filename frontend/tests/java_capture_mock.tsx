import React from 'react';
import {createRoot} from 'react-dom/client';
import JavaAnswer from '../src/components/JavaAnswer';
import JavaWindow from '../src/components/JavaWindow';
import JudgeTaskStatus from '../src/components/JudgeTaskStatus';
const mode=new URLSearchParams(location.search).get('mode')||'stdin';
createRoot(document.getElementById('root')!).render(<>
<JavaAnswer attemptId="assessment-test" trialRevision={1} question={{id:'q',entrypoint:'Main',judge_mode:mode}} value={null} allowImport={false} onChange={()=>{}}/>
<section id="staff"><JudgeTaskStatus id="staff" onChange={()=>{}}/></section>
<section id="student"><JudgeTaskStatus id="student" attemptId="own" onChange={()=>{}}/></section>
<section id="invalid"><JavaWindow png="https://example.invalid/no.png"/></section>
</>);
