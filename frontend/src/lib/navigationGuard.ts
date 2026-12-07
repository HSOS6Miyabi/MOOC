import {createContext,useContext,useEffect} from 'react';
type Guard=()=>boolean;
export function createNavigationGuards(){
 const guards=new Set<Guard>();
 return {
  register(guard:Guard){guards.add(guard);return ()=>{guards.delete(guard);};},
  check(){for(const guard of guards)if(!guard())return false;return true;}
 };
}
export const NavigationGuardContext=createContext<ReturnType<typeof createNavigationGuards>>({register:()=>()=>{},check:()=>true});

export function useNavigationProtection(pending:boolean,message:string,blocked=false){
 const navigation=useContext(NavigationGuardContext);
 useEffect(()=>{
  if(!pending&&!blocked)return;
  const unregister=navigation.register(()=>!blocked&&(!pending||window.confirm(message)));
  const beforeUnload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',beforeUnload);
  return()=>{unregister();window.removeEventListener('beforeunload',beforeUnload);};
 },[navigation,pending,message,blocked]);
}
