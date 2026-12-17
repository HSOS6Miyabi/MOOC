import {createRoot} from 'react-dom/client';
import PdfViewer from '../src/components/PdfViewer';
import '../src/style.css';

createRoot(document.getElementById('root')!).render(
 <main style={{width:680,maxWidth:'100%',margin:'0 auto'}}>
  <PdfViewer url="/tests/fixtures/pdfjs-preview-sample.pdf" title="测试文档"/>
 </main>
);
