import {createRoot} from 'react-dom/client';
import ManagedTemplates from '../src/screens/ManagedTemplates';
import '../src/style.css';
import '../src/workspace-theme.css';
document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light';
const noop=()=>{};
createRoot(document.getElementById('root')!).render(<main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1100px)',padding:12,margin:'0 auto'}}><ManagedTemplates family="mail" onDirtyChange={noop} onBusyChange={noop} canWrite={false} smtpEnabled={false}/></main>);