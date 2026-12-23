import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ChevronLeft,ChevronRight,Maximize2,Minimize2,Play,X} from 'lucide-react';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import {pdfCanvasSize} from '../lib/pdfCanvas';
import './powerpoint-presentation.css';

export type PdfPresentationState={
 pdf:PDFDocumentProxy|null;
 getPage:()=>number;
 onReturn:(page:number)=>void;
};
export type PdfPresentationAction=(state:PdfPresentationState)=>ReactNode;

export function isPowerPointMediaType(value:unknown){
 return value==='application/vnd.ms-powerpoint'||
  value==='application/vnd.openxmlformats-officedocument.presentationml.presentation';
}

type PageSize={width:number;height:number};

function PresentationSlide({pdf,page}:{pdf:PDFDocumentProxy;page:number}){
 const stage=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null);
 const [available,setAvailable]=useState<PageSize|null>(null);
 const [frame,setFrame]=useState<(PageSize&{page:number})|null>(null),[failed,setFailed]=useState(false),[retry,tryAgain]=useState(0);
 useLayoutEffect(()=>{
  const el=stage.current;if(!el)return;
  const measure=()=>{
   const width=el.clientWidth,height=el.clientHeight;
   if(width>0&&height>0)setAvailable(previous=>previous?.width===width&&previous.height===height?previous:{width,height});
  };
  measure();
  if(typeof ResizeObserver==='undefined'){
   window.addEventListener('resize',measure);
   return()=>window.removeEventListener('resize',measure);
  }
  const observer=new ResizeObserver(measure);observer.observe(el);
  return()=>observer.disconnect();
 },[]);

 useEffect(()=>{
  const element=canvas.current;
  if(!element||!available)return;
  let cancelled=false,task:ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']>|undefined;
  setFailed(false);
  void pdf.getPage(page).then(async sheet=>{
   if(cancelled)return;
   const original=sheet.getViewport({scale:1});
   if(!(original.width>0&&original.height>0))throw new Error('Invalid slide dimensions');
   const viewport=sheet.getViewport({scale:Math.min(available.width/original.width,available.height/original.height)});
   const backing=pdfCanvasSize(viewport.width,viewport.height,devicePixelRatio||1);
   // Changing the visible backing size clears the canvas before PDF.js has drawn.
   // Paint into a bounded detached surface, then replace the visible pixels together.
   const staging=document.createElement('canvas');
   staging.width=backing.width;staging.height=backing.height;
   try{
    const context=staging.getContext('2d');
    if(!context)throw new Error('Canvas unavailable');
    task=sheet.render({canvasContext:context,viewport,transform:backing.transform});
    await task.promise;
    if(cancelled)return;
    const display=element.getContext('2d');
    if(!display)throw new Error('Canvas unavailable');
    element.width=backing.width;element.height=backing.height;
    display.drawImage(staging,0,0);
    setFrame({width:viewport.width,height:viewport.height,page});
   }finally{
    staging.width=0;staging.height=0;
   }
  }).catch(()=>{
   if(!cancelled){setFrame(null);setFailed(true);}
  });
  return()=>{cancelled=true;task?.cancel();};
 },[pdf,page,available,retry]);

 // Keep the last rendered image fitted without stretching it while the new pixels render.
 const fit=frame&&available?Math.min(1,available.width/frame.width,available.height/frame.height):1;
 const immediateFit=typeof CSS!=='undefined'&&CSS.supports('container-type','size')&&CSS.supports('width','1cqh');
 const displaySize=frame?(immediateFit?{width:`min(${frame.width*fit}px, 100cqw, ${100*frame.width/frame.height}cqh)`,height:'auto',aspectRatio:`${frame.width} / ${frame.height}`}:{width:frame.width*fit,height:frame.height*fit}):undefined;
 return <div ref={stage} className="sc-ppt-stage">
  <canvas ref={canvas} hidden={!frame||failed} role="img" aria-label={'第 '+(frame?.page??page)+' 张幻灯片'}
   style={displaySize}/>
  {!failed&&(!frame||frame.page!==page)&&<p role="status" className={frame?'sc-ppt-pending-caption':undefined}>正在加载第 {page} 张幻灯片…</p>}
  {failed&&<div role="alert">第 {page} 张幻灯片加载失败。
   <button type="button" onClick={event=>{
    event.currentTarget.closest<HTMLElement>('.sc-ppt-surface')?.focus({preventScroll:true});
    tryAgain(value=>value+1);
   }}>重新加载</button>
  </div>}
 </div>;
}

type ActivePresentation={pdf:PDFDocumentProxy;page:number;ownedFullscreen:boolean;leaveToViewport:boolean};
function leaveFullscreen(){
 try{return document.exitFullscreen?.().catch(()=>{})??Promise.resolve();}
 catch{return Promise.resolve();}
}

function PowerPointPresentation({pdf,getPage,onReturn}:PdfPresentationState){
 const title=useId(),trigger=useRef<HTMLButtonElement>(null);
 const dialog=useRef<HTMLDialogElement>(null),surface=useRef<HTMLDivElement>(null);
 const previousButton=useRef<HTMLButtonElement>(null),nextButton=useRef<HTMLButtonElement>(null);
 const active=useRef<ActivePresentation|null>(null);
 const latest=useRef({pdf,onReturn});latest.current={pdf,onReturn};
 const [show,setShow]=useState(false),[page,setPage]=useState(1);
 const [fullscreen,setFullscreen]=useState(false),[otherFullscreen,setOtherFullscreen]=useState(false);
 const pointer=useRef<{id:number;x:number;y:number;kind:'touch'|'mouse';dragged:boolean}|null>(null);
 const restoreTarget=useRef<HTMLButtonElement|null>(null);
 const supported=document.fullscreenEnabled&&typeof Element.prototype.requestFullscreen==='function';
 const restoreFocus=useCallback(()=>{
  const button=restoreTarget.current;if(!button)return;
  requestAnimationFrame(()=>{
   if(active.current||restoreTarget.current!==button||document.fullscreenElement===surface.current)return;
   if(button.isConnected&&!button.disabled)button.focus({preventScroll:true});
   restoreTarget.current=null;
  });
 },[]);

 const stop=useCallback((restore:boolean)=>{
  const value=active.current;if(!value)return;
  active.current=null;pointer.current=null;
  const exiting=surface.current&&document.fullscreenElement===surface.current?leaveFullscreen():undefined;
  if(dialog.current?.open)dialog.current.close();
  setShow(false);setFullscreen(false);
  if(restore&&latest.current.pdf===value.pdf){
   latest.current.onReturn(value.page);
   restoreTarget.current=trigger.current;
   if(exiting)void exiting.then(restoreFocus);else restoreFocus();
  }
 },[restoreFocus]);

 useEffect(()=>{
  const layer=surface.current;
  const changed=()=>{
   const own=!!layer&&document.fullscreenElement===layer;
   setFullscreen(own);
   setOtherFullscreen(!!document.fullscreenElement&&!own);
   const value=active.current;
   if(!value){if(own)void leaveFullscreen();else restoreFocus();return;}
   if(value.ownedFullscreen&&!own){
    const explicit=value.leaveToViewport;
    value.leaveToViewport=false;value.ownedFullscreen=false;
    // A browser-handled Escape may not deliver a keyboard event to the page.
    // Leaving our fullscreen via the button is different: keep presenting.
    if(!explicit)stop(true);
   }else if(own)value.ownedFullscreen=true;
  };
  document.addEventListener('fullscreenchange',changed);
  return()=>{
   document.removeEventListener('fullscreenchange',changed);
   if(layer&&document.fullscreenElement===layer)void leaveFullscreen();
   active.current=null;restoreTarget.current=null;
  };
 },[stop,restoreFocus]);
 useEffect(()=>{if(active.current&&active.current.pdf!==pdf)stop(false);},[pdf,stop]);

 function requestFullscreen(){
  const layer=surface.current;
  if(!layer||!document.fullscreenEnabled||document.fullscreenElement||typeof layer.requestFullscreen!=='function')return;
  try{
   void layer.requestFullscreen().then(()=>{
    if(!active.current&&document.fullscreenElement===layer)void leaveFullscreen();
   },()=>{/* Browser denied fullscreen: keep the viewport-filling dialog shown. */});
  }catch{/* The viewport-filling dialog still works. */}
 }
 function start(){
  const modal=dialog.current;
  if(!pdf||!modal||modal.open)return;
  const initial=Math.min(pdf.numPages,Math.max(1,getPage()));
  try{modal.showModal();}catch{return;}
  restoreTarget.current=null;
  active.current={pdf,page:initial,ownedFullscreen:false,leaveToViewport:false};
  setPage(initial);setShow(true);setFullscreen(false);setOtherFullscreen(!!document.fullscreenElement);
  surface.current?.focus({preventScroll:true});
  // Request synchronously in the user's gesture; do not await PDF rendering.
  requestFullscreen();
 }
 function toggleFullscreen(){
  const value=active.current;if(!value||!surface.current)return;
  if(document.fullscreenElement===surface.current){
   value.leaveToViewport=true;
   try{void document.exitFullscreen().catch(()=>{value.leaveToViewport=false;});}
   catch{value.leaveToViewport=false;}
  }else requestFullscreen();
 }
 function move(value:number,relative=true){
  const state=active.current;if(!state)return;
  const next=Math.min(state.pdf.numPages,Math.max(1,relative?state.page+value:value));
  if(next===state.page)return;
  const focused=document.activeElement;
  // A focused button that becomes disabled drops keyboard focus out of the dialog.
  if((next===1&&focused===previousButton.current)||(next===state.pdf.numPages&&focused===nextButton.current)){
   surface.current?.focus({preventScroll:true});
  }
  state.page=next;setPage(next);
 }
 function keys(event:KeyboardEvent<HTMLDivElement>){
  if(event.nativeEvent.isComposing||event.altKey||event.ctrlKey||event.metaKey)return;
  if(event.key==='Tab'){
   // Native fullscreen/dialog Tab can leave the document at an end of the control row.
   const buttons=surface.current&&Array.from(surface.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button=>button.getClientRects().length>0&&getComputedStyle(button).visibility!=='hidden');
   if(!buttons?.length)return;
   const first=buttons[0],last=buttons[buttons.length-1],focused=document.activeElement;
   if(event.shiftKey&&(focused===first||focused===surface.current))last.focus({preventScroll:true});
   else if(!event.shiftKey&&focused===last)first.focus({preventScroll:true});
   else return;
  }
  else if(event.key==='Escape')stop(true);
  else if(['ArrowRight','ArrowDown','PageDown'].includes(event.key))move(1);
  else if(['ArrowLeft','ArrowUp','PageUp'].includes(event.key))move(-1);
  else if(event.key==='Home')move(1,false);
  else if(event.key==='End'&&active.current)move(active.current.pdf.numPages,false);
  else if(event.key===' '&&!(event.target instanceof HTMLButtonElement))move(event.shiftKey?-1:1);
  else return;
  event.preventDefault();event.stopPropagation();
 }

 return <>
  <button ref={trigger} type="button" className="document-tool-button sc-ppt-present-button" aria-label="放映" title="放映" aria-haspopup="dialog" disabled={!pdf} onClick={start}>
   <Play size={15} fill="currentColor" aria-hidden="true"/><span className="document-tool-label">放映</span>
  </button>
  {createPortal(<dialog ref={dialog} className="sc-ppt-presentation" aria-labelledby={title}
   onCancel={event=>{event.preventDefault();stop(true);}} onClose={()=>stop(true)}>
   <div ref={surface} className="sc-ppt-surface" tabIndex={-1} onKeyDown={keys}
    aria-keyshortcuts="ArrowLeft ArrowRight PageUp PageDown Home End Space Escape">
    <h2 className="sc-ppt-sr-only" id={title}>幻灯片放映</h2>
    {show&&pdf&&active.current?.pdf===pdf&&<>
     <div className="sc-ppt-slide-area"
      onPointerDown={event=>{
       if(!event.isPrimary)return;
       const kind=event.pointerType;
       if(kind!=='touch'&&(kind!=='mouse'||event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey
        ||!(event.target instanceof HTMLCanvasElement)))return;
       pointer.current={id:event.pointerId,x:event.clientX,y:event.clientY,kind,dragged:false};
      }}
      onPointerMove={event=>{
       const origin=pointer.current;
       if(origin?.kind==='mouse'&&origin.id===event.pointerId&&Math.hypot(event.clientX-origin.x,event.clientY-origin.y)>6)origin.dragged=true;
      }}
      onPointerCancel={event=>{if(pointer.current?.id===event.pointerId)pointer.current=null;}}
      onPointerLeave={event=>{if(pointer.current?.kind==='mouse'&&pointer.current.id===event.pointerId)pointer.current=null;}}
      onPointerUp={event=>{
       const origin=pointer.current;
       if(!origin||origin.id!==event.pointerId)return;
       pointer.current=null;
       const dx=event.clientX-origin.x,dy=event.clientY-origin.y;
       if(origin.kind==='touch'){
        if(Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.5)move(dx<0?1:-1);
       }else if(!origin.dragged&&Math.hypot(dx,dy)<=6&&event.button===0&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey
        &&event.target instanceof HTMLCanvasElement){
        surface.current?.focus({preventScroll:true});move(1);
       }
      }}>
      <PresentationSlide pdf={pdf} page={page}/>
     </div>
     <div className="sc-ppt-controls" role="group" aria-label="幻灯片控制">
      <button ref={previousButton} type="button" aria-label="上一张幻灯片" title="上一张（←）" disabled={page<=1} onClick={()=>move(-1)}><ChevronLeft size={19} aria-hidden="true"/></button>
      <output aria-live="polite" aria-label="幻灯片页码">{page} / {pdf.numPages}</output>
      <button ref={nextButton} type="button" aria-label="下一张幻灯片" title="下一张（→ / 空格）" disabled={page>=pdf.numPages} onClick={()=>move(1)}><ChevronRight size={19} aria-hidden="true"/></button>
      <button type="button" aria-label="退出放映" title="退出放映（Esc）" onClick={()=>stop(true)}><X size={17} aria-hidden="true"/><span>退出</span></button>
      <button type="button" aria-label={fullscreen?'退出浏览器全屏':'进入浏览器全屏'} aria-pressed={fullscreen}
       title={otherFullscreen?'另一个查看器正在全屏':!supported?'此浏览器不支持原生全屏':fullscreen?'退出浏览器全屏':'进入浏览器全屏'}
       disabled={otherFullscreen||!supported} onClick={toggleFullscreen}>
       {fullscreen?<Minimize2 size={17} aria-hidden="true"/>:<Maximize2 size={17} aria-hidden="true"/>}<span>{fullscreen?'退出全屏':'全屏'}</span>
      </button>
     </div>
    </>}
   </div>
  </dialog>,document.body)}
 </>;
}

export const powerpointPresentationAction:PdfPresentationAction=state=><PowerPointPresentation {...state}/>;
