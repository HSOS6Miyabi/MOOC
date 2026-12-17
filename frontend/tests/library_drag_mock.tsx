import {createRoot} from 'react-dom/client';
import Library from '../src/screens/Library';
import {ClassAcademicSettings} from '../src/components/AcademicManagement';
import ModuleSettings from '../src/components/ModuleSettings';
import {Panel} from '../src/components/ui';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import '../src/style.css';
import type {Collection} from '../src/lib/api';

const collection:Collection={id:'collection-1',name:'测试课程集',description:'课程资料',kind:'course',published:false,owner_id:'owner-1'};
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
const settings=new URLSearchParams(location.search).has('settings');
createRoot(document.getElementById('root')!).render(settings?<QueryClientProvider client={client}>
 <div className="class-settings-panels">
  <ClassAcademicSettings classroom={{id:'class-1',name:'测试教学班'}} owner={false} onChange={()=>{}} onBack={()=>{}}/>
  <ModuleSettings classId="class-1"/>
  <Panel title="教学班设置"><p>测试教学班</p></Panel>
 </div>
</QueryClientProvider>:<Library initialCollection={collection}/>);
