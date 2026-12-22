import {useCallback,useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import {ChevronLeft,ChevronRight,ScanLine} from 'lucide-react';
import DocumentToolbar,{type DocumentToolbarHandle} from './DocumentToolbar';
import {PdfTextCache} from '../lib/pdfTextCache';
import {pdfCanvasSize} from '../lib/pdfCanvas';
import {PDF_ZOOM_LEVELS,pdfFitScale,pdfPageInput,pdfZoomStep} from '../lib/pdfViewport';
import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {ErrorMessage} from './ui';
import {EmbeddedHeightGrip,useEmbeddedViewportHeight} from './EmbeddedViewportResize';
import './pdf-viewer.css';

export type PdfPresentationAction=(state:{pdf:PDFDocumentProxy|null;getPage:()=>number;onReturn:(page:number)=>void})=>ReactNode;

type SearchMatch={page:number;excerpt:string};
function PdfSearchResults({searched,matches,navigate}:{searched:boolean;matches:readonly SearchMatch[];navigate:(page:number)=>void}){
 const viewport=useRef<HTMLDivElement>(null),height=useEmbeddedViewportHeight();
 const [long,setLong]=useState(false);
 useLayoutEffect(()=>{
  const box=viewport.current;
  if(!box||matches.length<2){setLong(false);return;}
  // Ignore the additional grip clearance when measuring the original 220px surface.
  const measure=()=>setLong(box.scrollHeight-Math.max(0,parseFloat(getComputedStyle(box).paddingBottom)-12)>220);
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(measure);
  observer.observe(box);return()=>observer.disconnect();
 },[searched,matches]);
 if(!searched)return null;
 const adjustable=matches.length>1&&(long||height.height!==null);
 return <div className="pdf-search-results-frame">
  <div ref={viewport} className={'pdf-search-results'+(adjustable?' pdf-search-results-adjustable':'')}
   role="region" aria-label="文档搜索结果" aria-live="polite" tabIndex={matches.length?0:undefined} style={adjustable?height.style:undefined}>
   {matches.length===0?<p className="muted">未找到匹配内容。</p>:<>
    <p className="muted">找到 {matches.length} 个包含该关键词的页面。</p>
    {matches.map(match=><button type="button" className="text-button" key={match.page} onClick={()=>navigate(match.page)}>第 {match.page} 页 · {match.excerpt}</button>)}
   </>}
  </div>
  {adjustable&&<div className="pdf-search-results-grip">
   <EmbeddedHeightGrip target={viewport} state={height} label="调整搜索结果区高度"/>
  </div>}
 </div>;
}

type PageSize={width:number;height:number};
const pageTexts=new WeakMap<PDFDocumentProxy,PdfTextCache>();
function readPageText(pdf:PDFDocumentProxy,page:number){
 let cache=pageTexts.get(pdf);
 if(!cache){cache=new PdfTextCache();pageTexts.set(pdf,cache);}
 return cache.read(page,async()=>{
  const document=await pdf.getPage(page);
  const content=await document.getTextContent();
  return content.items.map(item=>'str' in item?item.str:'').join(' ');
 });
}

function Sheet({pdf,number,fallback,availableWidth,zoom,active,retry,onSize,onError}:{
 pdf:PDFDocumentProxy;number:number;fallback:PageSize;availableWidth:number;zoom:number|null;
 active:boolean;retry:number;onSize:(number:number,size:PageSize)=>void;onError:(message:string)=>void;
}){
 const canvas=useRef<HTMLCanvasElement>(null),[size,setSize]=useState<PageSize>();
 useEffect(()=>{
  const element=canvas.current;
  if(!element||!active)return;
  let disposed=false,task:ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']>|undefined;
  void pdf.getPage(number).then(async document=>{
   if(disposed)return;
   const original=document.getViewport({scale:1});
   if(original.width<=0||original.height<=0)throw new Error('Invalid page dimensions');
   const measured={width:original.width,height:original.height};
   setSize(previous=>previous?.width===measured.width&&previous.height===measured.height?previous:measured);
   onSize(number,measured);
   const viewport=document.getViewport({scale:zoom??pdfFitScale(original.width,availableWidth)});
   const backing=pdfCanvasSize(viewport.width,viewport.height,devicePixelRatio||1);
   const context=element.getContext('2d');
   if(!context)throw new Error('Canvas unavailable');
   element.width=backing.width;element.height=backing.height;
   task=document.render({canvasContext:context,viewport,transform:backing.transform});
   await task.promise;
  }).catch(()=>{if(!disposed)onError('第 '+number+' 页加载失败，请重试。');});
  return()=>{disposed=true;task?.cancel();};
 },[pdf,number,availableWidth,zoom,active,retry,onSize,onError]);
 const geometry=size??fallback;
 const scale=zoom??pdfFitScale(geometry.width,availableWidth);
 return <div className="pdf-sheet" style={{width:geometry.width*scale,aspectRatio:geometry.width/geometry.height}} data-pdf-page={number}>
  {active&&<canvas ref={canvas} role="img" aria-label={'第 '+number+' 页'}/>}
 </div>;
}

export default function PdfViewer({url,title,downloadUrl,presentationAction}:{url:string;title:string;downloadUrl?:string|null;presentationAction?:PdfPresentationAction}){
 const viewer=useRef<HTMLElement>(null),toolbar=useRef<DocumentToolbarHandle>(null);
 const scroll=useRef<HTMLDivElement>(null),searchVersion=useRef(0),loadedUrl=useRef<string|null>(null);
 const [fullscreen,setFullscreen]=useState(false);
 useEffect(()=>{
  const update=()=>setFullscreen(document.fullscreenElement===viewer.current);
  document.addEventListener('fullscreenchange',update);
  return()=>document.removeEventListener('fullscreenchange',update);
 },[]);
 function toggleFullscreen(){
  const box=viewer.current;
  if(!box)return;
  if(document.fullscreenElement===box)void document.exitFullscreen().catch(()=>{});
  else if(document.fullscreenEnabled)void box.requestFullscreen().catch(()=>{});
 }
 const viewportHeight=useEmbeddedViewportHeight(),resizeAnchor=useRef<number|null>(null);
 const presentationAnchor=useRef<{page:number;fraction:number}|null>(null);
 const resumedPresentationAnchor=useRef<{page:number;fraction:number}|null>(null);
 const currentPage=useRef(1),editingPage=useRef(false),programmaticTop=useRef<number|null>(null);
 const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[page,setPage]=useState(1),[width,setWidth]=useState(600),[zoom,updateZoom]=useState<number|null>(null);
 const [sizes,setSizes]=useState(new Map<number,PageSize>()),[firstSize,setFirstSize]=useState<PageSize>({width:612,height:792});
 const [error,setError]=useState(''),[loading,setLoading]=useState(true),[text,setText]=useState(''),[textError,setTextError]=useState(false);
 const [documentRetry,setDocumentRetry]=useState(0),[pageRetry,setPageRetry]=useState(0);
 const [pageField,setPageField]=useState('1'),[searchError,setSearchError]=useState('');
 const [query,setQuery]=useState(''),[matches,setMatches]=useState<SearchMatch[]>([]),[searching,setSearching]=useState(false),[searchProgress,setSearchProgress]=useState(0),[searched,setSearched]=useState(false);
 function setZoom(value:number|null){resizeAnchor.current=null;resumedPresentationAnchor.current=null;updateZoom(value);}

 useEffect(()=>{
  let disposed=false,task:ReturnType<typeof import('pdfjs-dist')['getDocument']>|undefined;
  searchVersion.current++;loadedUrl.current=null;presentationAnchor.current=null;resumedPresentationAnchor.current=null;
  currentPage.current=1;editingPage.current=false;programmaticTop.current=null;
  setPdf(null);setError('');setPage(1);setPageField('1');setZoom(null);setSizes(new Map());
  setText('');setTextError(false);setLoading(true);setQuery('');setSearchError('');setMatches([]);setSearched(false);setSearching(false);setSearchProgress(0);
  void import('pdfjs-dist').then(async api=>{
   if(disposed)return;
   api.GlobalWorkerOptions.workerSrc=workerURL;
   const load=(source:string)=>{task=api.getDocument({url:source,withCredentials:false,isEvalSupported:false});return task.promise;};
   let document:PDFDocumentProxy;
   try{document=await load(url);}catch(error){
    if(disposed||!url.startsWith('/api/v1/assets/')||url.includes('proxy=1'))throw error;
    await task?.destroy();if(disposed)return;
    document=await load(url+(url.includes('?')?'&':'?')+'proxy=1');
   }
   if(disposed)return;
   const first=(await document.getPage(1)).getViewport({scale:1});
   if(!disposed){loadedUrl.current=url;setFirstSize({width:first.width,height:first.height});setPdf(document);setLoading(false);}
  }).catch(()=>{if(!disposed){setError('文档预览加载失败，请稍后重试。');setLoading(false);}});
  return()=>{disposed=true;searchVersion.current++;void task?.destroy();};
 },[url,documentRetry]);

 useLayoutEffect(()=>{
  const box=scroll.current;if(!box)return;
  const measure=()=>{
   if(!box.clientWidth)return;
   const style=getComputedStyle(box);
   setWidth(Math.max(1,box.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0)));
  };
  measure();
  if(typeof ResizeObserver==='undefined'){
   window.addEventListener('resize',measure);
   return()=>window.removeEventListener('resize',measure);
  }
  const observer=new ResizeObserver(measure);
  observer.observe(box);return()=>observer.disconnect();
 },[]);

 const measurePage=useCallback((number:number,size:PageSize)=>{
  setSizes(previous=>{
   const value=previous.get(number);
   if(value?.width===size.width&&value.height===size.height)return previous;
   const next=new Map(previous);next.set(number,size);return next;
  });
 },[]);
 const scrollToPage=useCallback((number:number,withinPage=0)=>{
  const box=scroll.current,sheet=box?.children[number-1] as HTMLElement|undefined;
  if(!box||!sheet)return;
  const padding=parseFloat(getComputedStyle(box).paddingTop)||0;
  const target=Math.min(Math.max(0,Math.max(0,sheet.offsetTop-padding)+withinPage*sheet.offsetHeight),Math.max(0,box.scrollHeight-box.clientHeight));
  programmaticTop.current=target;
  box.scrollTop=target;
 },[]);
 function navigatePage(next:number,withinPage=0){
  if(!pdf)return;
  resizeAnchor.current=null;resumedPresentationAnchor.current=null;
  const target=Math.min(Math.max(1,next),pdf.numPages);
  currentPage.current=target;setPage(target);setPageField(String(target));scrollToPage(target,withinPage);
  if(toolbar.current?.finishSearch())scroll.current?.focus({preventScroll:true});
 }
 function beginPresentation(){
  const number=currentPage.current,box=scroll.current,sheet=box?.children[number-1] as HTMLElement|undefined;
  presentationAnchor.current=null;
  if(box&&sheet?.offsetHeight){
   const padding=parseFloat(getComputedStyle(box).paddingTop)||0;
   const start=Math.max(0,sheet.offsetTop-padding);
   presentationAnchor.current={page:number,fraction:(box.scrollTop-start)/sheet.offsetHeight};
  }
  return number;
 }
 function returnFromPresentation(number:number){
  const anchor=presentationAnchor.current;presentationAnchor.current=null;
  // If the presenter stayed on the original reading page, retain its content
  // anchor even when the page was remeasured after a viewport size change.
  const resumed=anchor?.page===number?anchor:null;
  navigatePage(number,resumed?.fraction??0);
  // Native fullscreen may deliver the final ResizeObserver update after onReturn.
  resumedPresentationAnchor.current=resumed;
 }
 function submitPageField(){
  if(!pdf)return;
  navigatePage(pdfPageInput(pageField,currentPage.current,pdf.numPages));
 }
 useEffect(()=>{
  if(!pdf)return;
  let disposed=false;
  setText('');setTextError(false);
  void readPageText(pdf,page).then(value=>{if(!disposed)setText(value);})
   .catch(()=>{if(!disposed)setTextError(true);});
  return()=>{disposed=true;};
 },[pdf,page,pageRetry]);
 useLayoutEffect(()=>{
  const resumed=resumedPresentationAnchor.current,number=currentPage.current;
  if(pdf)scrollToPage(number,resumed?.page===number?resumed.fraction:0);
 },[pdf,width,zoom,scrollToPage]);
 useLayoutEffect(()=>{
  const box=scroll.current,anchor=resizeAnchor.current;
  if(!box||anchor===null)return;
  const next=Math.min(anchor,Math.max(0,box.scrollHeight-box.clientHeight));
  programmaticTop.current=next;box.scrollTop=next;
 },[viewportHeight.height]);

 function trackScroll(){
  const box=scroll.current;
  if(!box||!pdf||!box.children.length)return;
  if(programmaticTop.current!==null){
   const current=programmaticTop.current;programmaticTop.current=null;
   if(Math.abs(box.scrollTop-current)<=1)return;
  }
  resizeAnchor.current=null;resumedPresentationAnchor.current=null;
  const atEnd=box.scrollTop>0&&box.scrollTop+box.clientHeight>=box.scrollHeight-1;
  const current=box.children[currentPage.current-1] as HTMLElement|undefined;
  const marker=atEnd?box.scrollHeight:box.scrollTop+Math.min(box.clientHeight/2,(current?.offsetHeight??box.clientHeight)/2);
  let low=0,high=box.children.length-1;
  while(low<high){
   const mid=Math.ceil((low+high)/2);
   if((box.children[mid] as HTMLElement).offsetTop<=marker)low=mid;
   else high=mid-1;
  }
  if(low+1!==currentPage.current){
   currentPage.current=low+1;setPage(low+1);
   if(!editingPage.current)setPageField(String(low+1));
  }
 }

 const currentSize=sizes.get(page)??firstSize;
 const actualScale=zoom??pdfFitScale(currentSize.width,width);
 const increase=pdfZoomStep(actualScale,1),decrease=pdfZoomStep(actualScale,-1);
 const resizePercent=Math.round(actualScale*100);
 const buffer=Math.min(6,Math.max(2,Math.ceil(1000/(currentSize.height*actualScale))));
 function viewportKeys(event:KeyboardEvent<HTMLDivElement>){
  if(event.target!==event.currentTarget||!pdf||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing)return;
  const horizontalOverflow=event.currentTarget.scrollWidth>event.currentTarget.clientWidth+1;
  if(event.key==='PageUp'||(!horizontalOverflow&&event.key==='ArrowLeft'))navigatePage(currentPage.current-1);
  else if(event.key==='PageDown'||(!horizontalOverflow&&event.key==='ArrowRight'))navigatePage(currentPage.current+1);
  else if(event.key==='Home')navigatePage(1);
  else if(event.key==='End')navigatePage(pdf.numPages);
  else if(event.key==='+'||event.key==='='){if(increase!==null)setZoom(increase);}
  else if(event.key==='-'){if(decrease!==null)setZoom(decrease);}
  else if(event.key==='0')setZoom(null);
  else return;
  event.preventDefault();
 }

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

 return <section ref={viewer} className="pdf-viewer" aria-label={title+'文档预览'}>
  <DocumentToolbar key={url} ref={toolbar} disabled={!pdf} downloadUrl={downloadUrl}
   presentationAction={pdf&&loadedUrl.current===url?presentationAction?.({pdf,getPage:beginPresentation,onReturn:returnFromPresentation}):undefined}
   fullscreen={fullscreen} fullscreenAvailable={typeof document!=='undefined'&&document.fullscreenEnabled} onFullscreen={toggleFullscreen}
   navigation={<form className="document-toolbar-pagination" onSubmit={event=>{event.preventDefault();submitPageField();}} aria-label="文档分页">
    <button type="button" className="document-tool-button" disabled={!pdf||page<=1} aria-label="上一页" title="上一页" onClick={()=>navigatePage(currentPage.current-1)}><ChevronLeft size={19} aria-hidden="true"/></button>
    <label><input aria-label="文档页码" type="number" inputMode="numeric" min={1} max={pdf?.numPages||1} step={1} disabled={!pdf} value={pageField}
     onFocus={()=>{editingPage.current=true;}} onChange={event=>setPageField(event.currentTarget.value)}
     onBlur={()=>{editingPage.current=false;submitPageField();}}
     onKeyDown={event=>{
      if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}
      if(event.key==='Escape'){event.preventDefault();setPageField(String(currentPage.current));}
     }}/> / <span data-pdf-page-count>{pdf?.numPages||'—'}</span><span className="document-page-unit">页</span></label>
    <button type="button" className="document-tool-button" disabled={!pdf||page>=pdf.numPages} aria-label="下一页" title="下一页" onClick={()=>navigatePage(currentPage.current+1)}><ChevronRight size={19} aria-hidden="true"/></button>
    <output className="pdf-reader-sr-only" aria-live="polite">{pdf?'第 '+page+' 页，共 '+pdf.numPages+' 页；缩放 '+resizePercent+'%':''}</output>
   </form>}
   zoom={<div className="document-toolbar-zoom" role="group" aria-label="调整显示比例">
    <button type="button" className="document-tool-button" aria-label="缩小文档" title="缩小（-）" disabled={!pdf||decrease===null} onClick={()=>setZoom(decrease)}>−</button>
    <select aria-label="文档缩放" value={zoom??'fit'} disabled={!pdf} onChange={event=>{
     const value=event.currentTarget.value;
     if(value==='fit')setZoom(null);else if(PDF_ZOOM_LEVELS.some(level=>String(level)===value))setZoom(Number(value));
    }}>
     <option value="fit">适宽 {pdf?resizePercent+'%':''}</option>
     {PDF_ZOOM_LEVELS.map(level=><option value={level} key={level}>{Math.round(level*100)}%</option>)}
    </select>
    <button type="button" className="document-tool-button" aria-label="放大文档" title="放大（+）" disabled={!pdf||increase===null} onClick={()=>setZoom(increase)}>+</button>
    <button type="button" className="document-tool-button" aria-pressed={zoom===null} disabled={!pdf} onClick={()=>setZoom(null)} title="适应宽度，不超过原始大小（0）" aria-label="适应宽度"><ScanLine size={18} aria-hidden="true"/><span className="document-tool-label">适应宽度</span></button>
   </div>}
   search={<>
  <form className="pdf-search" onSubmit={event=>{event.preventDefault();void searchDocument();}}>
   <label>全文搜索<input type="search" value={query} placeholder="输入关键词" onChange={event=>{searchVersion.current++;setQuery(event.target.value);setSearching(false);setSearched(false);setMatches([]);setSearchProgress(0);setSearchError('');}}/></label>
   <button type="submit" className="secondary" disabled={!pdf||searching||!query.trim()}>{searching?'正在搜索…':'搜索'}</button>
   {searching&&<span className="muted" role="status">已搜索 {Math.ceil(searchProgress)}%</span>}
  </form>
  <ErrorMessage message={searchError}/>
  <PdfSearchResults key={url} searched={searched} matches={matches} navigate={navigatePage}/>
   </>}
   pageText={textError?<p role="status">当前页面无法提取文本，仍可查看文档图像。</p>:
    <div className="pdf-text">{text?<p>{text}</p>:<p className="muted">当前页面暂无可复制文本。</p>}</div>}/>
  <ErrorMessage message={error}/>
  {error&&<button type="button" className="secondary" onClick={()=>{if(pdf){setError('');setPageRetry(n=>n+1);}else setDocumentRetry(n=>n+1);}}>重新加载{pdf?'页面':'文档'}</button>}
  {loading&&<p className="muted" role="status">正在加载文档页面…</p>}
  <div className="pdf-page" ref={scroll} style={viewportHeight.style} tabIndex={0} role="region" aria-label="文档阅读区"
   aria-keyshortcuts="PageUp PageDown Home End + - 0" onScroll={trackScroll} onKeyDown={viewportKeys}>
   {pdf&&Array.from({length:pdf.numPages},(_,i)=><Sheet key={url+':'+i} pdf={pdf} number={i+1} fallback={firstSize} availableWidth={width} zoom={zoom}
    active={Math.abs(i+1-page)<=buffer} retry={pageRetry} onSize={measurePage} onError={setError}/>)}
  </div>
  {pdf&&<EmbeddedHeightGrip target={scroll} state={viewportHeight} label="调整文档阅读区高度" beforeChange={()=>{resumedPresentationAnchor.current=null;if(resizeAnchor.current===null&&scroll.current)resizeAnchor.current=scroll.current.scrollTop;}}/>}
 </section>;
}
