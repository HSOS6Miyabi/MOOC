import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useState} from 'react';
import QuestionEditor,{newQuestion} from '../src/components/QuestionEditor';
import Assessments from '../src/screens/Assessments';
import {ViewportErrors} from '../src/components/VisibleErrors';
import '../src/style.css';

function ResourceEditor(){const [q,setQ]=useState(()=>newQuestion('java'));return <QuestionEditor classId={new URL(location.href).searchParams.get('dataTeacher')||''} value={q} onChange={setQ} onRemove={()=>{}}/>}
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
Object.assign(window,{fixtureRefreshAttachmentPolicy:()=>client.refetchQueries({queryKey:['question-attachment-policy','class-1']})});
createRoot(document.getElementById('root')!).render(
 <QueryClientProvider client={client}>
  {new URL(location.href).searchParams.has("dataTeacher")?<ResourceEditor/>:<Assessments classId="class-1" userId="teacher-1" manage assistantEnabled={false}/>}
  <ViewportErrors/>
 </QueryClientProvider>
);
