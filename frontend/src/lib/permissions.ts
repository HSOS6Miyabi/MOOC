import type {User} from './api';
export const hasAdministration=(user:User)=>user.platform_role==='admin'||(user.permission_codes??[]).some(code=>code.startsWith('directory.')||code.startsWith('system.')||code==='class.directory'||code==='class.create');
export const allows=(permissions:readonly string[],code:string)=>permissions.includes(code);
