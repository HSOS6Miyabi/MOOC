import {StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createNavigationGuards,NavigationGuardContext} from '../src/lib/navigationGuard';
import Attempt from '../src/screens/Attempt';

function Fixture(){
 const [navigation]=useState(createNavigationGuards),[left,setLeft]=useState(false);
 const exit=()=>setLeft(true);
 return <NavigationGuardContext.Provider value={navigation}>
  {left?<p role="status">已离开合成作答</p>:<>
   <button type="button" onClick={()=>{if(navigation.check())exit();}}>模拟导航离开</button>
   <Attempt id="expired-synthetic-attempt" assistantEnabled={false} onBack={exit}/>
  </>}
 </NavigationGuardContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture/></StrictMode>);
