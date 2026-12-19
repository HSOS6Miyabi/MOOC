import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import JavaFileWorkspace,{type JavaFile} from '../src/components/JavaFileWorkspace';
import {EditorPolicy} from '../src/components/EditorActions';
import {makeCodeHistory} from '../src/lib/codeHistory';

const initial:JavaFile[]=[{name:'Main.java',content:'class Main {}'},{name:'Helper.java',content:'class Helper {}'}];
const scope=new URLSearchParams(location.search);
const account=scope.get('account')??'fixture-a';
const activity=scope.get('activity')??'assignment-a';
const protectedMode=scope.has('exam');
function Fixture(){
 const [files,setFiles]=useState(initial),[locked,setLocked]=useState(false);
 const history=makeCodeHistory('attempt',account,[activity,'question-a','java'],{files:initial},'合成默认模板');
 return <main style={{maxWidth:'100%'}}>
  <h1>合成代码历史测试</h1>
  <button type="button" onClick={()=>setLocked(v=>!v)}>切换只读</button>
  <EditorPolicy.Provider value={{clipboardRestricted:protectedMode,browserRestricted:protectedMode}}>
   <JavaFileWorkspace files={files} onChange={setFiles} history={history} readOnly={locked} editorLabel="合成源代码" />
  </EditorPolicy.Provider>
 </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
