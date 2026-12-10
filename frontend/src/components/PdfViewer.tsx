import {useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import {PdfTextCache} from '../lib/pdfTextCache';
import {pdfCanvasSize} from '../lib/pdfCanvas';
import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {ErrorMessage} from './ui';
import './pdf-viewer.css';

type SearchMatch={page:number;excerpt:string};
const pageTexts=new WeakMap<PDFDocumentProxy,PdfTextCache>();
function readPageText(pdf:PDFDocumentProxy,page:number){
 let cache=pageTexts.get(pdf);
 if(!cache){cache=new PdfTextCache();pageTexts.set(pdf,cache);}
 return cache.read(page,async()=>{
  const document=await pdf.getPage(page);
  const content=await document.getTextContent();
  return content.items.map((item:any)=>item.str||'').join(' ');
 });
}

export default function PdfViewer({url,title}:{url:string;title:string}){
 const canvas=useRef<HTMLCanvasElement>(null),container=useRef<HTMLDivElement>(null),searchVersion=useRef(0);
 const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[page,setPage]=useState(1),[width,setWidth]=useState(600),[zoom,setZoom]=useState(1),[error,setError]=useState(''),[loading,setLoading]=useState(true),[text,setText]=useState(''),[textError,setTextError]=useState(false),[documentRetry,setDocumentRetry]=useState(0),[pageRetry,setPageRetry]=useState(0);
 const [pageField,setPageField]=useState('1'),[searchError,setSearchError]=useState('');
 const [query,setQuery]=useState(''),[matches,setMatches]=useState<SearchMatch[]>([]),[searching,setSearching]=useState(false),[searchProgress,setSearchProgress]=useState(0),[searched,setSearched]=useState(false);

 useEffect(()=>{
  let disposed=false,task:any;
  searchVersion.current++;
  setPdf(null);setError('');setPage(1);setPageField('1');setText('');setTextError(false);setLoading(true);setQuery('');setSearchError('');setMatches([]);setSearched(false);setSearching(false);setSearchProgress(0);
  void import('pdfjs-dist').then(async api=>{
   if(disposed)return;
   api.GlobalWorkerOptions.workerSrc=workerURL;
   const load=async (source:string)=>{task=api.getDocument({url:source,withCredentials:false,isEvalSupported:false});return await task.promise as PDFDocumentProxy;};
   let document:PDFDocumentProxy;
   try{document=await load(url);}catch(error){if(disposed||!url.startsWith('/api/v1/assets/')||url.includes('proxy=1'))throw error;await task?.destroy();if(disposed)return;document=await load(url+(url.includes('?')?'&':'?')+'proxy=1');}
   if(!disposed)setPdf(document);
  }).catch(()=>{if(!disposed){setError('文档预览加载失败，请稍后重试。');setLoading(false);}});
  return()=>{disposed=true;searchVersion.current++;void task?.destroy();};
 },[url,documentRetry]);

 useEffect(()=>{
  if(!container.current)return;
  const observer=new ResizeObserver(entries=>setWidth(Math.max(200,entries[0].contentRect.width-24)));
  observer.observe(container.current);
  return()=>observer.disconnect();
 },[]);

 function navigatePage(next:number){setPage(next);setPageField(String(next));}
 useEffect(()=>{
  if(!pdf)return;
  let disposed=false,render:any;
  setLoading(true);setError('');setText('');setTextError(false);
  void pdf.getPage(page).then(async document=>{
   if(disposed||!canvas.current)return;
   const original=document.getViewport({scale:1}),scale=width/original.width*zoom,viewport=document.getViewport({scale}),element=canvas.current;
   const backing=pdfCanvasSize(viewport.width,viewport.height,devicePixelRatio||1);
   const context=element.getContext('2d');
   if(!context)throw new Error('Canvas unavailable');
   element.width=backing.width;element.height=backing.height;element.style.width=viewport.width+'px';element.style.height=viewport.height+'px';
   render=document.render({canvasContext:context,viewport,transform:backing.transform});
   await render.promise;
   if(disposed)return;
   setLoading(false);
   try{const content=await readPageText(pdf,page);if(!disposed)setText(content);}catch{if(!disposed)setTextError(true);}
  }).catch(()=>{if(!disposed){setError('当前页面无法显示，请切换页面或重新打开文档。');setLoading(false);}});
  return()=>{disposed=true;render?.cancel();};
 },[pdf,page,width,zoom,pageRetry]);

 async function searchDocument(){
  if(!pdf||searching||!query.trim())return;
  const token=++searchVersion.current,needle=query.trim().replace(/\s+/g,' ').toLocaleLowerCase();
  setSearching(true);setSearched(false);setMatches([]);setSearchProgress(0);setSearchError('');
  const found:SearchMatch[]=[];
  try{
   for(let index=1;index<=pdf.numPages;index++){
    if(token!==searchVersion.current)return;
    const content=await readPageText(pdf,index);
    if(token!==searchVersion.current)return;
    const pageText=content.replace(/\s+/g,' ').trim();
    const lowered=pageText.toLocaleLowerCase(),position=lowered.indexOf(needle);
    if(position>=0){
     const from=Math.max(0,position-45),to=Math.min(pageText.length,position+needle.length+75);
     found.push({page:index,excerpt:(from>0?'…':'')+pageText.slice(from,to)+(to<pageText.length?'…':'')});
    }
    setSearchProgress(Math.ceil(index/pdf.numPages*100));
   }
   if(token===searchVersion.current){setMatches(found);setSearched(true);}
  }catch{
   if(token===searchVersion.current)setSearchError('文档搜索失败，请稍后重试。');
  }finally{
   if(token===searchVersion.current)setSearching(false);
  }
 }

 return <section className="pdf-viewer" ref={container} aria-label={`${title}文档预览`}>
  <div className="pdf-toolbar"><div className="pdf-pagination">
   <button className="secondary" disabled={!pdf||page<=1} onClick={()=>navigatePage(page-1)}>上一页</button>
   <label>第 <input aria-label="文档页码" type="number" min={1} max={pdf?.numPages||1} step={1} style={{width:`calc(${Math.max(4,String(pdf?.numPages||1).length)}ch + 2rem)`}} disabled={!pdf} value={pageField} onChange={e=>{const raw=e.target.value;setPageField(raw);const n=Number(raw);if(pdf&&Number.isInteger(n)&&n>=1&&n<=pdf.numPages)setPage(n);}} onBlur={()=>{const n=Number(pageField);const next=pdf&&pageField.trim()&&Number.isInteger(n)?Math.max(1,Math.min(pdf.numPages,n)):page;navigatePage(next);}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}}}/> / {pdf?.numPages||'—'} 页</label>
   <button className="secondary" disabled={!pdf||page>=pdf.numPages} onClick={()=>navigatePage(page+1)}>下一页</button></div>
   <select aria-label="文档缩放" value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={0.75}>75%</option><option value={1}>适应宽度</option><option value={1.25}>125%</option><option value={1.5}>150%</option></select>
  </div>
  <form className="pdf-search" onSubmit={e=>{e.preventDefault();void searchDocument();}}>
   <label>全文搜索<input type="search" value={query} placeholder="输入关键词" onChange={e=>{searchVersion.current++;setQuery(e.target.value);setSearching(false);setSearched(false);setMatches([]);setSearchProgress(0);setSearchError('');}}/></label>
   <button type="submit" className="secondary" disabled={!pdf||searching||!query.trim()}>{searching?'正在搜索…':'搜索'}</button>
   {searching&&<span className="muted" role="status">已搜索 {Math.ceil(searchProgress)}%</span>}
  </form>
  <ErrorMessage message={searchError}/>
  {searched&&<div className="pdf-search-results" aria-live="polite">{matches.length===0?<p className="muted">未找到匹配内容。</p>:<><p className="muted">找到 {matches.length} 个包含该关键词的页面。</p>{matches.map(match=><button type="button" className="text-button" key={match.page} onClick={()=>navigatePage(match.page)}>第 {match.page} 页 · {match.excerpt}</button>)}</>}</div>}
  <ErrorMessage message={error}/>
  {error&&<button type="button" className="secondary" onClick={()=>{if(pdf)setPageRetry(n=>n+1);else setDocumentRetry(n=>n+1);}}>重新加载{pdf?'页面':'文档'}</button>}
  {loading&&<p className="muted" role="status">正在加载文档页面…</p>}
  <div className="pdf-page"><canvas ref={canvas} aria-label={`第 ${page} 页`} style={{visibility:loading||error?'hidden':'visible'}}/></div>
  {textError&&<p className="muted" role="status">当前页面无法提取文本，仍可查看文档图像。</p>}
  {text&&<details className="pdf-text"><summary>查看本页文本</summary><p>{text}</p></details>}
 </section>;
}
