export type Answers=Record<string,unknown>;

function equal(a:unknown,b:unknown):boolean{
 if(Object.is(a,b))return true;
 if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
 if(Array.isArray(a)!==Array.isArray(b))return false;
 const left=a as Record<string,unknown>,right=b as Record<string,unknown>;
 const keys=Object.keys(left);
 return keys.length===Object.keys(right).length&&keys.every(key=>Object.hasOwn(right,key)&&equal(left[key],right[key]));
}

export function mergeAnswers(base:Answers,local:Answers,remote:Answers,unconfirmed?:Answers){
 const merged:Answers={},conflicts:string[]=[];
 for(const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){
  const original=unconfirmed&&equal(remote[key],unconfirmed[key])?unconfirmed[key]:base[key];
  const changed=!equal(local[key],original);
  if(changed&&!equal(remote[key],original)&&!equal(local[key],remote[key]))conflicts.push(key);
  const source=changed?local:remote;
  if(Object.hasOwn(source,key))merged[key]=source[key];
 }
 return {answers:merged,conflicts,dirty:!equal(merged,remote)};
}

export function resolveAnswers(local:Answers,remote:Answers,conflicts:string[],useLocal:boolean):Answers{
 if(useLocal)return local;
 const answers={...local};
 for(const key of conflicts){if(Object.hasOwn(remote,key))answers[key]=remote[key];else delete answers[key];}
 return answers;
}
