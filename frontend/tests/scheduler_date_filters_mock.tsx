import {createRoot} from 'react-dom/client';
import AdminScheduler from '../src/screens/AdminScheduler';
import {ViewportErrors} from '../src/components/VisibleErrors';
import '../src/style.css';
createRoot(document.getElementById('root')!).render(<main className="workspace"><AdminScheduler showReports={false} canManage={false} onBusyChange={()=>{}}/><ViewportErrors/></main>);
