import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import RuntimeSettings from '../src/screens/RuntimeSettings';
import '../src/style.css';
import '../src/workspace-theme.css';
const noop=()=>{};
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><main className="workspace"><button type="button">其他正常控件</button><RuntimeSettings onDirtyChange={noop} onBusyChange={noop}/></main></QueryClientProvider>);