import {useRef,type RefObject} from 'react';
import './editor-resize.css';

/** Resize only the viewport; keep the native text node, selection and undo history alive. */
export function ResizeGrip({target,label,min=84}:{target:RefObject<HTMLElement|null>;label:string;min?:number}){
 const drag=useRef<{id:number;start:number;y:number}|null>(null);
 const update=(height:number)=>{const el=target.current;if(!el)return;el.style.height=Math.max(min,Math.min(Math.max(min,window.innerHeight-72),Math.round(height)))+'px';};
 const reset=()=>target.current?.style.removeProperty('height');
 return <span className="editor-height-grip" role="button" aria-label={label} tabIndex={0} title="上下拖动，或用方向键调整高度；双击或回车恢复默认"
  onClick={e=>e.preventDefault()}
  onPointerDown={e=>{if(e.button!==0||drag.current||!target.current)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,start:target.current.getBoundingClientRect().height,y:e.clientY};}}
  onPointerMove={e=>{const d=drag.current;if(d&&d.id===e.pointerId)update(d.start+e.clientY-d.y);}}
  onLostPointerCapture={()=>{drag.current=null;}} onDoubleClick={reset}
  onKeyDown={e=>{if(!target.current)return;const h=target.current.getBoundingClientRect().height;
   if(e.key==='ArrowDown')update(h+32);else if(e.key==='ArrowUp')update(h-32);else if(e.key==='Home')update(min);else if(e.key==='End')update(window.innerHeight);else if(e.key==='Enter'||e.key===' ')reset();else return;e.preventDefault();}}/>;
}
