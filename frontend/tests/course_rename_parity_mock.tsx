import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import CourseBlocksEditor from '../src/components/CourseBlocksEditor';
import PublishedCourseCodeBlock from '../src/components/PublishedCourseCodeBlock';
import JavaFileWorkspace from '../src/components/JavaFileWorkspace';
import {courseCodeSyntax,type AuthorCourseBlock} from '../src/lib/courseBlocks';
import '../src/style.css';
import '../src/screens/course-author.css';

const original={id:'synthetic-rename-block',kind:'code',files:[
 {name:'folder/Main.java',content:'// synthetic course source'},
 {name:'Helper.kt',content:'// synthetic Kotlin source',language:'kotlin'}
],entrypoint:'Helper.kt'} satisfies AuthorCourseBlock;
const readerIdentity={userId:'synthetic-rename-user',courseId:'synthetic-rename-course',contentRevision:1,blockId:original.id};
function Fixture(){
 const [blocks,setBlocks]=useState<AuthorCourseBlock[]>([original]);
 const [readOnlyWrites,setReadOnlyWrites]=useState(0);
 const readonly=new URLSearchParams(location.search).has('readonly');
 return <main className="workspace" style={{padding:12,width:'100%',boxSizing:'border-box'}}>
  <section id="author"><h2>合成教师代码</h2><CourseBlocksEditor blocks={blocks} change={setBlocks} disabled={readonly} onTransfer={()=>{}} attachments={{} as never}
   historyScope={{collectionId:'synthetic-rename-collection',resetBlocks:[original]}}/>
   <output hidden data-testid="author-draft">{JSON.stringify(blocks)}</output></section>
  <section id="reader"><h2>合成读者代码</h2>
   {readonly?<JavaFileWorkspace files={original.files} onChange={()=>setReadOnlyWrites(n=>n+1)} readOnly
    courseFiles={{editorLanguage:courseCodeSyntax,defaultExtension:'.txt'}} limit={32}/>:
    <PublishedCourseCodeBlock identity={readerIdentity} original={original.files} title="合成读者" entrypoint="folder/Main.java"/>}
   <output hidden data-testid="readonly-writes">{readOnlyWrites}</output>
  </section>
 </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
