// Isolated browser test entry. Loads the actual student Classroom and editors;
// the companion Playwright program supplies synthetic, loopback-only APIs.
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Classroom from '../src/screens/Classroom';
import {CurrentAvatarContext} from '../src/components/UserAvatar';
import '../src/style.css';
import '../src/workspace-theme.css';

const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function Fixture(){
 const [userId,setUserId]=useState('reader-a');
 return <QueryClientProvider client={client}><CurrentAvatarContext.Provider key={userId} value={{userId}}>
  <button type="button" onClick={()=>setUserId(id=>id==='reader-a'?'reader-b':'reader-a')}>切换测试账号</button>
  <main className="workspace"><Classroom classroom={{id:'class-a',name:'本地测试教学班',description:'',archived:false,owner_id:'teacher',my_role:'student'}}
   userId={userId} admin={false} onBack={()=>{}} initialTab="content"/></main>
 </CurrentAvatarContext.Provider></QueryClientProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
