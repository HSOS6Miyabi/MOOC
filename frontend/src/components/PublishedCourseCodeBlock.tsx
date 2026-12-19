import {lazy,Suspense,useMemo,useState} from 'react';
import type {JavaFile} from './JavaFileWorkspace';
import {runtimes,type Language} from './programming';
import type {CodeEditorProps} from './CodeEditor';
import ConfirmationDialog from './ConfirmationDialog';
import {
 courseCodeDraftKey,courseCodeModelKey,maxCourseDraftFiles,readCourseCodeDraft,
 sameCourseCodeFiles,saveCourseCodeDraft,type CourseCodeIdentity,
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
 const [files,setFiles]=useState(initial.files),[notice,setNotice]=useState(''),[error,setError]=useState(initial.error);
 const [resetOpen,setResetOpen]=useState(false),[generation,changeGeneration]=useState(0);
 const navigationView=useMemo(()=>({selected:entrypoint&&original.some(file=>file.name===entrypoint)?entrypoint:original[0]?.name??'',positions:new Map<string,number>()}),[generation]);
 function update(next:JavaFile[]){
  setFiles(next);setNotice('');
  if(!storageKey)return;
  try{saveCourseCodeDraft(window.localStorage,storageKey,next,original);setError('');}
  catch{setError('未能保存到此浏览器。编辑仍保留在当前页面。');}
 }
 function reset(){
  setResetOpen(false);setFiles(original.slice());changeGeneration(n=>n+1);
  if(storageKey){
   try{window.localStorage.removeItem(storageKey);setError('');}
   catch{setError('已恢复当前页面的原始代码，但无法删除旧本地草稿。刷新后旧草稿可能重新出现。');}
  }
  setNotice('已恢复发布时的文件与代码。');
 }
 return <>
  <div className="published-code-toolbar">
   <p className="muted">{storageKey?'编辑只保存在当前浏览器，不会提交给教师。':'未登录或无可用修订号。本次编辑只保留在当前页面。'} 当前练习不提供运行环境。</p>
   <button type="button" className="secondary" disabled={sameCourseCodeFiles(files,original)}
    onClick={()=>setResetOpen(true)}>恢复原始代码</button>
  </div>
  {error&&<p role="alert">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
  <Suspense fallback={<p role="status">正在加载代码编辑器…</p>}>
   <JavaFileWorkspace key={generation} navigationView={navigationView} files={files} onChange={update} courseFiles={courseFiles} language={defaultLanguage??'java'}
    limit={maxCourseDraftFiles} editorLabel={title+'代码编辑器'}/>
  </Suspense>
  {resetOpen&&<ConfirmationDialog title="恢复原始代码" confirmLabel="恢复原样" onCancel={()=>setResetOpen(false)} onConfirm={reset}>
   <p>只丢弃这个代码块的本地修改，恢复教师发布时的所有文件。</p>
  </ConfirmationDialog>}
 </>;
}
