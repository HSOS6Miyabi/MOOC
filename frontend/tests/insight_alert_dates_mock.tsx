import {createRoot} from 'react-dom/client';
import LearningInsights from '../src/screens/LearningInsights';
import '../src/style.css';
const student=new URLSearchParams(location.search).get('role')==='student';
createRoot(document.getElementById('root')!).render(<main className="workspace"><LearningInsights classId={student?'fixture-student':'fixture-teacher'} initialTab="alerts"/></main>);
