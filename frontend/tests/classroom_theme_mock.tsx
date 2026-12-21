import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import Classroom from '../src/screens/Classroom';
import '../src/style.css';
import '../src/workspace-theme.css';
document.documentElement.dataset.themeSurface='workspace';
document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light';
const classroom={id:'fixture-class',name:'合成课堂主题',description:'普通合成页面',archived:false,owner_id:'fixture-owner',owner_name:'示例教师',owner_username:'fixture-owner',my_role:'teacher'};
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><main className="workspace"><Classroom classroom={classroom} userId="fixture-owner" admin={false} onBack={()=>{}} initialTab="content"/></main></QueryClientProvider>);
