import {createRoot} from 'react-dom/client';
import {JudgeProgressOverlayProvider} from '../src/components/JudgeProgressOverlay';
import JudgeTaskStatus from '../src/components/JudgeTaskStatus';
import '../src/style.css';
import '../src/workspace-theme.css';
createRoot(document.getElementById('root')!).render(<main className="workspace">
 <JudgeProgressOverlayProvider><JudgeTaskStatus id="synthetic-requery-grade" onChange={()=>{}}/></JudgeProgressOverlayProvider>
</main>);
