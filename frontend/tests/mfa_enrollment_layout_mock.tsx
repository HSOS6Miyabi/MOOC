import {createRoot} from 'react-dom/client';
import MfaSecurity from '../src/components/MfaSecurity';
import LoginPasskeyPanel from '../src/components/LoginPasskeyPanel';
import {Panel} from '../src/components/ui';
import '../src/style.css';

createRoot(document.getElementById('root')!).render(<main className="workspace"><Panel title="账号安全"><MfaSecurity mode="manage"/><LoginPasskeyPanel/></Panel></main>);
