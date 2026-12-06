import {useQuery} from '@tanstack/react-query';
import {request} from './api';

export type Feature={id:string;label:string;classroom:boolean;site_enabled:boolean;class_enabled:boolean;enabled:boolean;requires:string|null};
export type FeatureSnapshot={modules:Feature[]};

export const featureKey=(classId?:string)=>['features',classId??'site'] as const;
export function useModuleFeatures(classId?:string,enabled=true){
 return useQuery({queryKey:featureKey(classId),queryFn:({signal})=>request<FeatureSnapshot>(classId?`/classes/${classId}/features`:'/features','GET',undefined,signal),enabled,refetchInterval:15000,retry:false});
}
export function allows(snapshot:FeatureSnapshot|undefined,id:string):boolean{
 return Array.isArray(snapshot?.modules)&&snapshot.modules.some(module=>module.id===id&&module.enabled===true);
}
