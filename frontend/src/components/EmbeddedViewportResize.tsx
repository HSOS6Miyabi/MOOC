import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode,type RefObject} from 'react';
import './embedded-viewport-resize.css';

const MIN_HEIGHT=180;
const MAX_HEIGHT=1800;
const STEP=32;
function maxHeight(coarse?:boolean){
 if(typeof window==='undefined')return MAX_HEIGHT;
 // The shared grip is touch-sized even when a phone is turned sideways.
 const touchViewport=window.innerWidth<=760||(coarse??window.matchMedia('(pointer: coarse)').matches);
 return touchViewport?Math.max(MIN_HEIGHT,Math.min(MAX_HEIGHT,window.innerHeight-72)):MAX_HEIGHT;
}
function clamp(height:number,max:number){
 return Math.max(MIN_HEIGHT,Math.min(max,Math.round(height)));
}

/** Same local height/reset model as the code editor; never remount the media. */
export function useEmbeddedViewportHeight(){
 const [custom,setCustom]=useState<number|null>(null),[max,setMax]=useState(maxHeight);
 useEffect(()=>{
  // A temporarily short viewport only limits display; it isn't a new user choice.
  const pointer=window.matchMedia('(pointer: coarse)');
  const measure=()=>setMax(maxHeight(pointer.matches));
  window.addEventListener('resize',measure);pointer.addEventListener('change',measure);measure();
  return()=>{window.removeEventListener('resize',measure);pointer.removeEventListener('change',measure);};
 },[]);
 const height=custom===null?null:clamp(custom,max);
 const style:CSSProperties|undefined=height===null?undefined:{height,maxHeight:'none'};
 return {height,max,style,resize:(value:number)=>setCustom(clamp(value,max)),reset:()=>setCustom(null)};
}
type HeightState=ReturnType<typeof useEmbeddedViewportHeight>;

export function EmbeddedHeightGrip({target,state,label,observeKey,beforeChange}:{target:RefObject<HTMLElement|null>;state:HeightState;label:string;observeKey?:unknown;beforeChange?:()=>void}){
 const drag=useRef<{id:number;y:number;start:number}|null>(null);
 const [measured,setMeasured]=useState<number>(MIN_HEIGHT);
 useLayoutEffect(()=>{
  const el=target.current;if(!el)return;
  const measure=()=>setMeasured(Math.round(el.getBoundingClientRect().height));
  measure();
  if(typeof ResizeObserver!=='undefined'){
   const observer=new ResizeObserver(measure);observer.observe(el);return()=>observer.disconnect();
  }
  window.addEventListener('resize',measure);return()=>window.removeEventListener('resize',measure);
 },[target,observeKey]);
 const value=clamp(state.height??measured,state.max);
 return <div className="embedded-height-grip" role="separator" aria-label={label} aria-orientation="horizontal"
  aria-valuemin={MIN_HEIGHT} aria-valuemax={state.max} aria-valuenow={value} aria-valuetext={value+' 像素'} tabIndex={0}
  title="上下拖动或方向键调整高度，双击或回车恢复默认"
  onPointerDown={event=>{if(event.button!==0||drag.current||!target.current)return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);drag.current={id:event.pointerId,y:event.clientY,start:target.current.getBoundingClientRect().height};}}
  onPointerMove={event=>{const point=drag.current;if(point?.id===event.pointerId){beforeChange?.();state.resize(point.start+event.clientY-point.y);}}}
  onLostPointerCapture={()=>{drag.current=null;}}
  onDoubleClick={()=>{beforeChange?.();state.reset();}}
  onKeyDown={event=>{
   if(!['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key))return;
   beforeChange?.();
   const h=target.current?.getBoundingClientRect().height??value;
   if(event.key==='ArrowDown')state.resize(h+STEP);
   else if(event.key==='ArrowUp')state.resize(h-STEP);
   else if(event.key==='Home')state.resize(MIN_HEIGHT);
   else if(event.key==='End')state.resize(state.max);
   else if(event.key==='Enter'||event.key===' ')state.reset();
   else return;
   event.preventDefault();
  }}>
  <span aria-hidden="true"/>
 </div>;
}
/** Keep the normal reading flow until a height is chosen. Scroll the actual content, not a second copy. */
export function ResizableCourseText({children,title,onReadingScroll}:{children:ReactNode;title:string;onReadingScroll?:()=>void}){
 const target=useRef<HTMLDivElement>(null),height=useEmbeddedViewportHeight(),custom=height.height!==null;
 return <>
  <div ref={target} className={'embedded-text-viewport'+(custom?' embedded-text-custom':'')}
   role="region" aria-label={'正文阅读区：'+title} tabIndex={custom?0:undefined} style={height.style}
   onScroll={custom&&onReadingScroll?event=>{if(event.nativeEvent.isTrusted)onReadingScroll();}:undefined}>{children}</div>
  <EmbeddedHeightGrip target={target} state={height} label={'调整正文阅读区高度：'+title}/>
 </>;
}

/** For both managed and ordinary linked/legacy videos, preserve object-fit. */
export function ResizableCourseVideo({children,label,className}:{children:ReactNode;label:string;className?:string}){
 const target=useRef<HTMLDivElement>(null),height=useEmbeddedViewportHeight();
 return <div className={'embedded-video-frame'+(className?' '+className:'')}>
  <div ref={target} className={'embedded-video-viewport'+(height.height===null?'':' embedded-video-custom')}
   style={height.height===null?undefined:{'--embedded-video-height':height.height+'px'} as CSSProperties}>{children}</div>
  <EmbeddedHeightGrip target={target} state={height} label={label}/>
 </div>;
}