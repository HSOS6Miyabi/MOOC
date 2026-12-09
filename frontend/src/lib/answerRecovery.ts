export type Answers=Record<string,unknown>;

export function ownValue<T>(record:Record<string,T>|null|undefined,key:string):T|undefined{
 return record&&Object.hasOwn(record,key)?record[key]:undefined;
}

function equal(a:unknown,b:unknown):boolean{
 if(Object.is(a,b))return true;
 if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
 if(Array.isArray(a)!==Array.isArray(b))return false;
 const left=a as Record<string,unknown>,right=b as Record<string,unknown>;
 const keys=Object.keys(left);
 return keys.length===Object.keys(right).length&&keys.every(key=>Object.hasOwn(right,key)&&equal(left[key],right[key]));
}

export function mergeAnswers(base:Answers,local:Answers,remote:Answers,unconfirmed?:Answers){
 const entries:[string,unknown][]=[],conflicts:string[]=[];
 for(const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){
  const baseValue=ownValue(base,key),remoteValue=ownValue(remote,key),localValue=ownValue(local,key),unconfirmedValue=ownValue(unconfirmed,key);
  const original=unconfirmed&&equal(remoteValue,unconfirmedValue)?unconfirmedValue:baseValue;
  const changed=!equal(localValue,original)||(unconfirmed!==undefined&&!equal(localValue,unconfirmedValue)&&!equal(remoteValue,baseValue));
  if(changed&&!equal(remoteValue,original)&&!equal(localValue,remoteValue))conflicts.push(key);
  const source=changed?local:remote;
  if(Object.hasOwn(source,key))entries.push([key,source[key]]);
 }
 const merged=Object.fromEntries(entries);
 return {answers:merged,conflicts,dirty:!equal(merged,remote)};
}

export function resolveAnswers(local:Answers,remote:Answers,conflicts:string[],useLocal:boolean):Answers{
 if(useLocal)return local;
 const answers=new Map(Object.entries(local));
 for(const key of conflicts){if(Object.hasOwn(remote,key))answers.set(key,remote[key]);else answers.delete(key);}
 return Object.fromEntries(answers);
}
