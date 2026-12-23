import {createRoot} from 'react-dom/client';
import TeachingWorkspace from '../src/screens/TeachingWorkspace';
import '../src/style.css';
import '../src/workspace-theme.css';
const readOnly=new URLSearchParams(location.search).has('readonly');
createRoot(document.getElementById('root')!).render(<main className="workspace" style={{width:'100%',boxSizing:'border-box',padding:12}}><TeachingWorkspace classId="synthetic-height-class" readOnly={readOnly} canApply={false}/></main>);
