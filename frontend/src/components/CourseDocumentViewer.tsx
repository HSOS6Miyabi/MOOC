import {lazy,Suspense} from 'react';
import './pdf-viewer.css';
import {powerpointPresentationAction} from './PowerPointPresentation';

const PdfViewer=lazy(()=>import('./PdfViewer'));

export type CourseDocumentKind='pdf'|'ppt'|'office';
export type CourseDocumentViewerProps={
 src:string;
 title:string;
 kind?:CourseDocumentKind;
 /** An authorized PDF preview, for example the asset preview URL after preview_ready. */
 previewSrc?:string|null;
 /** Omit when the viewer may see a preview but may not download the original. */
 downloadUrl?:string|null;
};

function safeDocumentUrl(value:string|null|undefined){
 if(!value)return null;
 const clean=value.trim();
 if(!clean||clean.startsWith('//'))return null;
 if(clean.startsWith('/')&&!clean.includes('\\'))return clean;
 try{
  const parsed=new URL(clean);
  return (parsed.protocol==='https:'||parsed.protocol==='http:')&&!parsed.username&&!parsed.password?parsed.href:null;
 }catch{return null;}
}

export default function CourseDocumentViewer({src,title,kind='office',previewSrc,downloadUrl}:CourseDocumentViewerProps){
 const preview=safeDocumentUrl(previewSrc)??(kind==='pdf'?safeDocumentUrl(src):null);
 const original=safeDocumentUrl(downloadUrl);
 return <div className="course-document-viewer">
  {preview?<Suspense fallback={<p role="status">正在加载文档查看器…</p>}>
   <PdfViewer url={preview} title={title} downloadUrl={original} presentationAction={kind==='ppt'||kind==='pdf'?powerpointPresentationAction:undefined}/>
  </Suspense>:<section className="upload-box course-document-fallback" aria-label={title+'文档预览状态'}>
   <p className="muted">{kind==='pdf'?'暂无可用的 PDF 预览。':'此 Office 文件尚无可用的 PDF 预览，不能在这里翻页或缩放。'}</p>
  </section>}
  {!preview&&original&&<a className="text-button course-document-original" href={original} target="_blank" rel="noopener noreferrer">打开原文件</a>}
 </div>;
}
