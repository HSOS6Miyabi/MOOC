import {createRoot} from 'react-dom/client';
import VideoUpload from '../src/components/VideoUpload';
import '../src/style.css';
import '../src/workspace-theme.css';
document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light';
const result={busy:[] as boolean[],asset:null as unknown,upload:[] as unknown[]};
Object.assign(window,{trialFixture:result});
createRoot(document.getElementById('root')!).render(<main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1100px)',padding:12,margin:'0 auto'}}><VideoUpload onAsset={asset=>{result.asset=asset;}} onBusy={v=>result.busy.push(v)}/></main>);