import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import AdminOperations from '../src/screens/AdminOperations';
import ScopedAdministration from '../src/screens/ScopedAdministration';
import SecurityCenter from '../src/screens/SecurityCenter';
import AiCallRecords from '../src/screens/AiCallRecords';
import {ViewportErrors} from '../src/components/VisibleErrors';
import type {User} from '../src/lib/api';
import '../src/style.css';
const mode=new URLSearchParams(location.search).get('mode');
const scoped={id:'fixture-reader',username:'fixture-reader',display_name:'合成授权读者',platform_role:'teacher',permission_codes:['system.audit.read']} as User;
const noop=()=>{};
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><main className="workspace">
 {mode==='scoped'?<ScopedAdministration user={scoped} initialSection="audit" onOpenClass={noop} onDirtyChange={noop} onBusyChange={noop}/>:
  mode==='logins'||mode==='alerts'?<SecurityCenter initialTab={mode} onDirtyChange={noop} onBusyChange={noop}/>:
  mode==='ai'?<AiCallRecords/>:
  <AdminOperations mode={mode==='jobs'?'jobs':'audit'} currentUserId="fixture-admin" onOpenClass={noop} canManageJobs={false}/>}
 <ViewportErrors/>
</main></QueryClientProvider>);
