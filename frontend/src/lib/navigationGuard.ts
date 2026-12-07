import {createContext} from 'react';
type Guard=()=>boolean;
export function createNavigationGuards(){
 const guards=new Set<Guard>();
 return {
  register(guard:Guard){guards.add(guard);return ()=>{guards.delete(guard);};},
  check(){for(const guard of guards)if(!guard())return false;return true;}
 };
}
export const NavigationGuardContext=createContext<ReturnType<typeof createNavigationGuards>>({register:()=>()=>{},check:()=>true});
