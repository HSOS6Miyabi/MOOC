import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import PdfViewer from '../src/components/PdfViewer';
import {powerpointPresentationAction,type PdfPresentationState} from '../src/components/PowerPointPresentation';
import '../src/style.css';
import '../src/workspace-theme.css';
// Use actual PDF.js and the product presentation component. Only delivery of
// the second page to the presenter is delayed, not the document reader.
const wrappers=new WeakMap<PDFDocumentProxy,PDFDocumentProxy>();
let released=false;
let failOnce=new URLSearchParams(location.search).has('fail');
window.addEventListener('fixture-release-slide',()=>{released=true;});
function action(s:PdfPresentationState){
 if(!s.pdf)return powerpointPresentationAction(s);
 const pdf=s.pdf;
 let wrapped=wrappers.get(pdf);
 if(!wrapped){
  wrapped=new Proxy(pdf,{get(target,key){
   if(key==='getPage')return async (page:number)=>{
    if(page===2&&!released){
     document.documentElement.dataset.fixturePendingSlide='2';
     await new Promise<void>(resolve=>window.addEventListener('fixture-release-slide',()=>resolve(),{once:true}));
     document.documentElement.dataset.fixtureReleaseObserved='2';
    }
    if(page===2&&failOnce){failOnce=false;throw new Error('synthetic delayed page failure');}
    const sheet=await target.getPage(page);
    if(page!==2)return sheet;
    document.documentElement.dataset.fixtureDeliveredSlide='2';
    return new Proxy(sheet,{get(target,key){
     const value=Reflect.get(target,key,target);
     if(key==='render')return (...args:Parameters<typeof target.render>)=>{document.documentElement.dataset.fixtureRenderSlide='2';return target.render(...args);};
     return typeof value==='function'?value.bind(target):value;
    }});
   };
   const value=Reflect.get(target,key,target);
   return typeof value==='function'?value.bind(target):value;
  }});
  wrappers.set(pdf,wrapped);
 }
 return powerpointPresentationAction({...s,pdf:wrapped});
}
function App(){
 const [allowed,setAllowed]=useState(true),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const revoke=()=>setAllowed(false),replace=()=>setRevision(n=>n+1);
  window.addEventListener('fixture-revoke-slide',revoke);window.addEventListener('fixture-replace-document',replace);
  return()=>{window.removeEventListener('fixture-revoke-slide',revoke);window.removeEventListener('fixture-replace-document',replace);};
 },[]);
 return <main style={{width:'100%',maxWidth:960,margin:'0 auto'}}>{allowed&&<PdfViewer title="合成延时放映" url={'/tests/fixtures/pdfjs-preview-sample.pdf?revision='+revision} presentationAction={action}/>}</main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
