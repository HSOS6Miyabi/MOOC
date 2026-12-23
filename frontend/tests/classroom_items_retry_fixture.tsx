import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import Classroom from '../src/screens/Classroom';
import {CurrentAvatarContext} from '../src/components/UserAvatar';
import '../src/style.css';
import '../src/workspace-theme.css';

const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
const teacher=new URLSearchParams(location.search).has('teacher');
const classroom={id:'class-a',name:'合成课堂',description:'',archived:false,owner_id:teacher?'fixture-reader':'local-teacher',my_role:teacher?'teacher':'student'};
document.documentElement.dataset.routeCallbacks='0';
createRoot(document.getElementById('root')!).render(
 <QueryClientProvider client={client}><CurrentAvatarContext.Provider value={{userId:'fixture-reader'}}>
  <main className="workspace"><Classroom classroom={classroom} userId="fixture-reader" admin={false}
   onBack={()=>{}} initialTab="content" onDestinationChange={destination=>{
    document.documentElement.dataset.routeCallbacks=String(Number(document.documentElement.dataset.routeCallbacks)+1);
    const next=new URL(location.href);
    next.searchParams.set('selected',destination.collectionId??'overview');
    if(destination.itemId)next.searchParams.set('item',destination.itemId);else next.searchParams.delete('item');
    history.pushState({},'',next);
   }}/></main>
 </CurrentAvatarContext.Provider></QueryClientProvider>);
