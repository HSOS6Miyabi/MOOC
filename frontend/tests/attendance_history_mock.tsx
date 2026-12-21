import {createRoot} from 'react-dom/client';
import Attendance from '../src/screens/Attendance';
import '../src/style.css';
const manage=new URLSearchParams(location.search).get('role')!=='student';
createRoot(document.getElementById('root')!).render(<main className="workspace"><Attendance classId={manage?'fixture-teacher':'fixture-student'} manage={manage}/></main>);
