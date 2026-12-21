import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import AdminOperations from '../src/screens/AdminOperations';
import ScopedAdministration from '../src/screens/ScopedAdministration';
import {ViewportErrors} from '../src/components/VisibleErrors';
import type {User} from '../src/lib/api';
import '../src/style.css';

const mode=new URLSearchParams(location.search).get('mode');
const scoped={id:'fixture-reader',username:'fixture-reader',display_name:'合成授权读者',platform_role:'teacher',permission_codes:['system.audit.read','directory.read']} as User;
const noOp=()=>{};
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><main className="workspace">
 {mode==='scoped'?<ScopedAdministration user={scoped} initialSection="audit" onOpenClass={noOp} onDirtyChange={noOp} onBusyChange={noOp}/>
  :<AdminOperations mode={mode==='jobs'?'jobs':'audit'} currentUserId="fixture-admin" onOpenClass={noOp} canManageJobs={false}/>}
 <ViewportErrors/>
</main></QueryClientProvider>);
