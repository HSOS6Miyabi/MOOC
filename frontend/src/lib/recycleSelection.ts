export const RECYCLE_SELECTION_LIMIT=100;

export function updateRecycleSelection<T>(selected:Record<string,T>,rows:readonly T[],key:(row:T)=>string,checked:boolean):Record<string,T>{
 const next={...selected};
 let count=Object.keys(next).length;
 for(const row of rows){
  const id=key(row);
  if(!checked){if(Object.hasOwn(next,id)){delete next[id];count--;}}
  else if(Object.hasOwn(next,id)){next[id]=row;}
  else if(count<RECYCLE_SELECTION_LIMIT){next[id]=row;count++;}
 }
 return next;
}
