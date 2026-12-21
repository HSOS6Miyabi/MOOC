import {createRoot} from 'react-dom/client';
import LearningInsights from '../src/screens/LearningInsights';
import '../src/style.css';
const role=new URLSearchParams(location.search).get('role')==='student'?'student':'teacher';
createRoot(document.getElementById('root')!).render(<main className="workspace"><LearningInsights classId={'fixture-'+role} initialTab="alerts"/></main>);
