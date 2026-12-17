import {createRoot} from 'react-dom/client';
import AdminOperations from '../src/screens/AdminOperations';
import '../src/style.css';

createRoot(document.getElementById('root')!).render(
 <AdminOperations mode="directory" currentUserId="current-admin" onOpenClass={()=>{}}/>
);
