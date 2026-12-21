import {createRoot} from 'react-dom/client';
import AdminReports from '../src/screens/AdminReports';
import '../src/style.css';
const schedulesOnly=location.search.includes('schedules');
createRoot(document.getElementById('root')!).render(<main className="workspace"><AdminReports schedulesOnly={schedulesOnly} canManage={false}/></main>);
