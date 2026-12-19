import {createRoot} from 'react-dom/client';
import AdminOperations from '../src/screens/AdminOperations';
import {ViewportErrors} from '../src/components/VisibleErrors';
import '../src/style.css';

createRoot(document.getElementById('root')!).render(<main className="workspace">
 <AdminOperations mode="directory" currentUserId="qa-admin" onOpenClass={()=>{}}/>
 <ViewportErrors/>
</main>);
