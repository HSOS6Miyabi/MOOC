import {lazy,Suspense} from 'react';
import {EditorPolicy} from '../src/components/EditorActions';
import {installExamControls} from '../src/lib/examSecurity';
import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import CodeEditor from '../src/components/CodeEditor';
import JavaFileWorkspace,{type JavaFile} from '../src/components/JavaFileWorkspace';
import '../src/style.css';

const initial='public class Main {\n    public static void main(String[] args) {\n        System.out.println(42);\n    }\n}\n';

function EditorTest(){
 const raw=new URLSearchParams(location.search).get('lang');
 const language=raw==='kotlin'||raw==='python'?raw:'java';
 const [value,setValue]=useState(language==='java'?initial:'');
 return <main style={{maxWidth:1000,margin:'16px auto',padding:'0 12px'}}>
  <CodeEditor language={language} value={value} onChange={setValue}/>
  <pre data-testid="document-value" style={{whiteSpace:'pre-wrap'}}>{value}</pre>
 </main>;
}

function WorkspaceTest(){
 const params=new URLSearchParams(location.search),clipboardRestricted=params.has('restricted'),browserRestricted=params.has('browser');
 useEffect(()=>installExamControls({clipboard:clipboardRestricted,browser:browserRestricted},()=>{}),[clipboardRestricted,browserRestricted]);
 const [files,setFiles]=useState<JavaFile[]>([
  {name:'src/pkg/Wrong.java',content:'package pkg;\npublic final class Main {\n}\n'},
  {name:'src/pkg/Conflict.java',content:'package pkg;\npublic class Main {\n}\n'}
 ]);
 return <main style={{maxWidth:1000,margin:'16px auto'}}>
  <EditorPolicy.Provider value={{clipboardRestricted,browserRestricted}}><JavaFileWorkspace files={files} onChange={setFiles} readOnly={params.has('readonly')}/></EditorPolicy.Provider>
  <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}} data-testid="workspace-files">{JSON.stringify(files)}</pre>
 </main>;
}

const Attempt=lazy(()=>import('../src/screens/Attempt'));
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('attempt')?<Suspense><Attempt id={new URLSearchParams(location.search).get("realId")||"mock-attempt"} assistantEnabled={false}/></Suspense>:
 new URLSearchParams(location.search).has('workspace')?<WorkspaceTest/>:<EditorTest/>
);
