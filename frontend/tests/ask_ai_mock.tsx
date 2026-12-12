import {createRoot} from 'react-dom/client';
import AskAI from '../src/components/AskAI';
import '../src/style.css';

const params=new URLSearchParams(window.location.search);
const mode=params.get('mode')||'available';
const props=mode==='no-class'
 ?{classOptions:[],userId:'mock-user'}
 :{classId:'mock-class',userId:'mock-user'};

createRoot(document.getElementById('root')!).render(<AskAI {...props}/>);
