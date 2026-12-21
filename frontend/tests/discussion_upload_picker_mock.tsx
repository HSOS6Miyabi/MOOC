import {createRoot} from 'react-dom/client';
import Discussion from '../src/components/Discussion';
import '../src/style.css';
import '../src/workspace-theme.css';
const readonly=new URLSearchParams(window.location.search).get('readonly')==='1';
createRoot(document.getElementById('root')!).render(<main className="workspace"><section className="panel"><Discussion classId="fixture-class" userId="fixture-user" compose={!readonly}/></section></main>);
