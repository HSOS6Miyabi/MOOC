import {createRoot} from 'react-dom/client';
import AdminNotifications from '../src/screens/AdminNotifications';
import '../src/style.css';
const noop=()=>{};
createRoot(document.getElementById('root')!).render(<main className="workspace"><AdminNotifications onDirtyChange={noop} onBusyChange={noop}/></main>);
