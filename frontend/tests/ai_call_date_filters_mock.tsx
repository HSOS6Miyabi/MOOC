import {createRoot} from 'react-dom/client';
import AiCallRecords from '../src/screens/AiCallRecords';
import {ViewportErrors} from '../src/components/VisibleErrors';
import '../src/style.css';
createRoot(document.getElementById('root')!).render(<main className="workspace"><AiCallRecords/><ViewportErrors/></main>);
