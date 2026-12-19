import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import RuntimeSettings from '../src/screens/RuntimeSettings';
import StorageSettings from '../src/components/StorageSettings';
import {ViewportErrors} from '../src/components/VisibleErrors';
import '../src/style.css';

const noop=()=>{};
const storage=new URLSearchParams(location.search).get('panel')==='storage';
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}>
 <main style={{width:'min(100%,1260px)',boxSizing:'border-box',margin:'auto',padding:'0 12px'}}>
  {storage?<StorageSettings/>:<RuntimeSettings onDirtyChange={noop} onBusyChange={noop}/>}
 </main><ViewportErrors/>
</QueryClientProvider>);
