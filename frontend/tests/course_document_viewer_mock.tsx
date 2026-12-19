import {createRoot} from 'react-dom/client';
import CourseDocumentViewer, {type CourseDocumentKind} from '../src/components/CourseDocumentViewer';
import '../src/style.css';

const query=new URLSearchParams(location.search);
const kind:CourseDocumentKind=query.get('kind')==='ppt'?'ppt':'pdf';
const original='/api/v1/assets/synthetic-course-ppt';
createRoot(document.getElementById('root')!).render(
 <main style={{boxSizing:'border-box',width:'min(100%,1360px)',padding:'0 12px',margin:'0 auto'}}>
  <CourseDocumentViewer
   kind={kind} title="Synthetic course material"
   src={kind==='pdf'?'/tests/fixtures/pdfjs-preview-sample.pdf':original}
   previewSrc={query.has('preview')?original+'/preview':undefined}
   downloadUrl={query.has('download')?original:undefined}/>
 </main>
);
