import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import CourseBlocksEditor from '../src/components/CourseBlocksEditor';
import type {AuthorCourseBlock} from '../src/lib/courseBlocks';
import '../src/style.css';
import '../src/screens/course-author.css';
const first = {id:'code-test',kind:'code',title:'合成代码块',
 files:[{name:'Main.java',content:'// 合成草稿，不执行'},{name:'QuiteLongSyntheticName.java',content:'// 第二份草稿，不执行'}],entrypoint:'Main.java'} satisfies AuthorCourseBlock;
function Fixture(){
 const [blocks,set]=useState<AuthorCourseBlock[]>([first]);
 const readOnly=new URLSearchParams(location.search).has('readonly');
 return <main className="workspace" style={{padding:12,width:'100%',boxSizing:'border-box'}}>
  <button type="button">工具栏外部</button>
  <CourseBlocksEditor blocks={blocks} change={set} disabled={readOnly} onTransfer={()=>{}} attachments={{} as never}
   historyScope={{collectionId:'synthetic',resetBlocks:[{...first,files:[{name:'Main.java',content:'// 只用于合成重置确认，不应用'}]}]}}/>
  <output hidden data-testid="draft">{JSON.stringify(blocks)}</output>
 </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
