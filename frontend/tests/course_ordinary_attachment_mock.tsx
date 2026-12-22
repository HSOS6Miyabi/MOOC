import {createRoot} from 'react-dom/client';
import PublishedCourseReader,{type PublishedCourseBlock} from '../src/components/PublishedCourseReader';
import '../src/style.css';
import '../src/workspace-theme.css';

const p=new URLSearchParams(location.search);
const id=p.has('invalid')?'https://invalid.example.test/fixture.txt':'00000000-0000-4000-8000-000000000101';
const blocks:PublishedCourseBlock[]=[{id:'fixture-intro',kind:'markdown',markdown:'**课程正文**'},
 {id:'fixture-attachment',kind:'attachment',title:'课程普通附件',asset_id:id}];
if(p.has('multiple'))blocks.push(
 {id:'fixture-unlabelled',kind:'attachment',asset_id:'00000000-0000-4000-8000-000000000102'},
 {id:'fixture-unsafe-name',kind:'attachment',asset_id:'00000000-0000-4000-8000-000000000103'},
);
createRoot(document.getElementById('root')!).render(<main className="workspace">
 <PublishedCourseReader blocks={blocks} courseId="fixture-course" contentRevision={3} allowDownload={!p.has('blocked')}/>
</main>);
