import type {JavaFile} from '../components/JavaFileWorkspace';

const prefix='smartcourse-reader-code:v1:';
export const maxCourseDraftFiles=32;
const maxDraftBytes=2*1024*1024;
const encoder=new TextEncoder();
const maxDraftFileBytes=262144;

export type CourseCodeIdentity={userId?:string|null;courseId:string;contentRevision:number;blockId:string};
export type DraftStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;

// This namespace is never consulted by the teacher editor, API, or server.
export function courseCodeDraftKey({userId,courseId,contentRevision,blockId}:CourseCodeIdentity):string|null{
 if(!userId||!courseId||!blockId||!Number.isSafeInteger(contentRevision)||contentRevision<1)return null;
 return prefix+JSON.stringify([userId,courseId,contentRevision,blockId]);
}

export function courseCodeModelKey({userId,courseId,contentRevision,blockId}:CourseCodeIdentity){
 return JSON.stringify([userId??null,courseId,contentRevision,blockId]);
}

export function readCourseCodeDraft(storage:DraftStorage,key:string):JavaFile[]|null{
 const raw=storage.getItem(key);
 if(!raw||raw.length>maxDraftBytes||encoder.encode(raw).byteLength>maxDraftBytes)return null;
 let value:unknown;
 try{value=JSON.parse(raw);}catch{return null;}
 if(!value||typeof value!=='object'||!('files' in value)||!Array.isArray(value.files)||
   value.files.length<1||value.files.length>maxCourseDraftFiles)return null;
 const names=new Set<string>(),files:JavaFile[]=[];
 for(const file of value.files){
  if(!file||typeof file!=='object'||typeof file.name!=='string'||typeof file.content!=='string'||
    encoder.encode(file.name).byteLength>240||encoder.encode(file.content).byteLength>maxDraftFileBytes||
    !file.name.split('/').every((part:string)=>part!=='.'&&part!=='..'&&/^[\p{L}\p{N}._$-]+$/u.test(part))||
    [...names].some(name=>name===file.name.toLowerCase()||name.startsWith(file.name.toLowerCase()+'/')||file.name.toLowerCase().startsWith(name+'/'))||('language' in file&&typeof file.language!=='string'))return null;
  names.add(file.name.toLowerCase());files.push({name:file.name,content:file.content,...(file.language?{language:file.language}:{})});
 }
 return files;
}

export function sameCourseCodeFiles(left:readonly JavaFile[],right:readonly JavaFile[]){
 return left.length===right.length&&left.every((file,index)=>file.name===right[index].name&&file.content===right[index].content&&file.language===right[index].language);
}

export function saveCourseCodeDraft(storage:DraftStorage,key:string,files:readonly JavaFile[],original:readonly JavaFile[]){
 if(sameCourseCodeFiles(files,original)){storage.removeItem(key);return;}
 if(files.length>maxCourseDraftFiles||files.some(file=>encoder.encode(file.content).byteLength>maxDraftFileBytes))throw new Error('Local file exceeds the size limit');
 const raw=JSON.stringify({files});
 if(raw.length>maxDraftBytes||encoder.encode(raw).byteLength>maxDraftBytes)throw new Error('Local draft exceeds the size limit');
 storage.setItem(key,raw);
}
