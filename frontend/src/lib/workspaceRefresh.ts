import {taskStatus,type Task} from './taskWorkspace.ts';

export function scheduleWorkspaceRefresh(
 tasks:readonly Task[]|undefined,now:number,refreshing:boolean,refresh:()=>void
):(()=>void)|undefined{
 if(refreshing||!tasks?.some(task=>taskStatus(task,now)==='finalizing'))return;
 const timer=setTimeout(refresh,5000);
 return ()=>clearTimeout(timer);
}
