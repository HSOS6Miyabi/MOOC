import {lazy,Suspense,useMemo,useState} from 'react';
import type {JavaFile} from './JavaFileWorkspace';
import {runtimes,type Language} from './programming';
import type {CodeEditorProps} from './CodeEditor';
import {makeCodeHistory} from '../lib/codeHistory';
import {
 courseCodeDraftKey,courseCodeModelKey,maxCourseDraftFiles,readCourseCodeDraft,
 saveCourseCodeDraft,type CourseCodeIdentity,
} from '../lib/courseReaderDraft';

const JavaFileWorkspace=lazy(()=>import('./JavaFileWorkspace'));
const knownLanguage=(value?:string|null):Language|undefined=>{
 const lower=value?.toLowerCase();
 return lower==='java'||lower==='kotlin'||lower==='python'?lower:undefined;
};
const extensionLanguage=(name:string)=>knownLanguage(Object.entries(runtimes).find(([, runtime])=>name.toLowerCase().endsWith(runtime.ext))?.[0]);
function courseSyntax(file:JavaFile,defaultLanguage?:Language):NonNullable<CodeEditorProps['language']>{
 return file.language?knownLanguage(file.language)??'plaintext':extensionLanguage(file.name)??
  (!file.name.includes('.')?defaultLanguage:undefined)??'plaintext';
}

type LocalWorkspaceProps={
 identity:CourseCodeIdentity;
 original:readonly JavaFile[];
 language?:string|null;
 title:string;
 entrypoint?:string|null;
};

export default function PublishedCourseCodeBlock(props:LocalWorkspaceProps){
 // A new account, lesson revision, or block gets a new editor model, undo stack
 // and initial draft read. It cannot inherit the previous component's state.
 return <LocalWorkspace key={courseCodeModelKey(props.identity)} {...props}/>;
}

function LocalWorkspace({identity,original,language,title,entrypoint}:LocalWorkspaceProps){
 const storageKey=courseCodeDraftKey(identity);
 const defaultLanguage=knownLanguage(language);
 const courseFiles=useMemo(()=>({editorLanguage:(file:JavaFile)=>courseSyntax(file,defaultLanguage),defaultExtension:defaultLanguage?runtimes[defaultLanguage].ext:'.txt'}),[defaultLanguage]);
 const [initial]=useState(()=>{
  if(!storageKey)return {files:original.slice(),error:''};
  try{return {files:readCourseCodeDraft(window.localStorage,storageKey)??original.slice(),error:''};}
  catch{return {files:original.slice(),error:'无法读取本地草稿。仍可编辑，但请不要依赖此浏览器的存储。'};}
 });
 const [files,setFiles]=useState(initial.files),[error,setError]=useState(initial.error);
 const history={...makeCodeHistory('reader',storageKey?identity.userId:null,
  [identity.courseId,String(identity.contentRevision),identity.blockId],
  {files:original,entrypoint:entrypoint&&original.some(file=>file.name===entrypoint)?entrypoint:undefined},'恢复教师发布时的所有文件与代码'),
  resetActionLabel:'恢复原始代码',resetConfirmLabel:'恢复原样'};
 const navigationView=useMemo(()=>({selected:entrypoint&&original.some(file=>file.name===entrypoint)?entrypoint:original[0]?.name??'',positions:new Map<string,number>()}),[entrypoint,original]);
 function update(next:JavaFile[]){
  setFiles(next);
  if(!storageKey)return;
  try{saveCourseCodeDraft(window.localStorage,storageKey,next,original);setError('');}
  catch{setError('未能保存到此浏览器。编辑仍保留在当前页面。');}
 }
 return <>
  <div className="published-code-toolbar">
   <p className="muted">{storageKey?'编辑只保存在当前浏览器，不会提交给教师。':'未登录或无可用修订号。本次编辑只保留在当前页面。'} 当前练习不提供运行环境。</p>
  </div>
  {error&&<p role="alert">{error}</p>}
  <Suspense fallback={<p role="status">正在加载代码编辑器…</p>}>
   <JavaFileWorkspace navigationView={navigationView} files={files} onChange={update} history={history} courseFiles={courseFiles} language={defaultLanguage??'java'}
    limit={maxCourseDraftFiles} editorLabel={title+'代码编辑器'}/>
  </Suspense>
 </>;
}
