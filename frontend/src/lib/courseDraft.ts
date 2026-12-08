export function draftChanged<T>(original:T|null,current:T|null):boolean{
 return original!==null&&current!==null&&JSON.stringify(original)!==JSON.stringify(current);
}
export function archivedDraftKey(key:string,updatedAt:string):string{return key+':history:'+encodeURIComponent(updatedAt);}
export function draftHistory(storage:Pick<Storage,'length'|'key'|'getItem'>,key:string):{key:string;updated_at:string}[]{
 const result:{key:string;updated_at:string}[]=[];
 for(let i=0;i<storage.length;i++){
  const candidate=storage.key(i);
  if(!candidate?.startsWith(key+':history:'))continue;
  try{const saved=JSON.parse(storage.getItem(candidate)||'null');if(saved&&Number.isFinite(Date.parse(saved.updated_at)))result.push({key:candidate,updated_at:saved.updated_at});}catch{}
 }
 return result.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at));
}
