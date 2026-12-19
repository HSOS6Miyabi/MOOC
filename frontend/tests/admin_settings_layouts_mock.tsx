import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import AdminUsers from '../src/screens/AdminUsers';
import '../src/style.css';

const noop=()=>{};
const queryClient=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}>
 <div className="shell">
  <aside aria-hidden="true"><strong>SmartCourse</strong></aside>
  <main className="workspace"><AdminUsers initialSection="roles" currentUserId="fixture-admin" onOpenClass={noop} onProfileSaved={noop} onDirtyChange={noop} onBusyChange={noop}/></main>
 </div>
</QueryClientProvider>);
