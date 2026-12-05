import {useEffect,useId,useRef,useState,type KeyboardEvent,type PointerEvent} from 'react';
import {BookOpen,FileText,Layers3,MessageSquare,Pause,Play,PlayCircle,RotateCcw,Search,Sparkles} from 'lucide-react';
import {createKnowledgeGeometry,createKnowledgeRenderer,knowledgeNodes,projectKnowledgePoint,type KnowledgeRenderer} from '../lib/knowledgeScene';

const icons=[BookOpen,FileText,PlayCircle,MessageSquare,Sparkles,Search];
const initialAngle={yaw:.3,pitch:.12};
const imageLabel='课程正文、文档文本、视频字幕、高频问答汇聚至课程知识库，供智能问答和资料检索使用';

function StaticUniverse({selected}:{selected:number}){
 const id=useId();
 const coords=knowledgeNodes.map((_,i)=>[320+186*Math.cos(i*Math.PI/3+.19),205+130*Math.sin(i*Math.PI/3+.19)]);
 return <svg className="hu-static-scene" viewBox="0 0 640 410" aria-hidden="true">
  <defs><radialGradient id={id}><stop stopColor="#a1fff0" stopOpacity=".9"/><stop offset=".35" stopColor="#45c9d4" stopOpacity=".3"/><stop offset="1" stopColor="#377ab0" stopOpacity="0"/></radialGradient></defs>
  <g fill="none" stroke="#76b6dc" strokeOpacity=".37"><ellipse cx="320" cy="205" rx="186" ry="130"/><ellipse cx="320" cy="205" rx="151" ry="72" transform="rotate(-32 320 205)"/><ellipse cx="320" cy="205" rx="151" ry="72" transform="rotate(52 320 205)"/></g>
  <circle cx="320" cy="205" r="108" fill={'url(#'+id+')'}/>
  <g fill="none" stroke="#91efdf" strokeOpacity=".52">{[24,43,65].map(r=><ellipse key={r} cx="320" cy="205" rx={r} ry="75"/>)}{[22,49].map(r=><ellipse key={r} cx="320" cy="205" rx="75" ry={r}/>)}<circle cx="320" cy="205" r="75"/></g>
  {coords.map(([x,y],i)=><g key={i}><path d={'M320 205L'+x+' '+y} fill="none" stroke={i<4?'#77bfff':'#b7aaff'} strokeWidth={selected===i?2.5:1} opacity={selected===i?.92:.5}/><circle cx={x} cy={y} r="31" fill={'url(#'+id+')'} opacity={selected===i?1:.4}/><circle cx={x} cy={y} r={selected===i?15:10} fill="#173950" stroke={selected===i?'#d4fff0':i<4?'#89c5ff':'#c2afff'} strokeWidth={selected===i?2.8:1.5}/><circle cx={x} cy={y} r="4" fill={i<4?'#a0d8ff':'#d6c9ff'}/></g>)}
 </svg>;
}
export default function KnowledgeUniverse({motion,inView}:{motion:boolean;inView:boolean}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const scene=useRef<HTMLDivElement>(null);
 const nodeLabel=useRef<HTMLSpanElement>(null);
 const [sceneVisible,setSceneVisible]=useState(false);
 const [activated,setActivated]=useState(false);
 useEffect(()=>{
  const element=scene.current;if(!element)return;
  if(typeof IntersectionObserver==='undefined'){setSceneVisible(true);return;}
  const observer=new IntersectionObserver(([entry])=>setSceneVisible(entry.isIntersecting),{threshold:.01});
  observer.observe(element);return()=>observer.disconnect();
 },[]);
 useEffect(()=>{if(inView&&sceneVisible)setActivated(true);},[inView,sceneVisible]);
 const renderer=useRef<KnowledgeRenderer|null>(null);
 const wake=useRef<()=>void>(()=>{});
 const angle=useRef({...initialAngle});
 const drag=useRef<{id:number;x:number;y:number}|null>(null);
 const [status,setStatus]=useState<'loading'|'webgl'|'fallback'>('loading');
 const [selected,setSelected]=useState(0);
 const [auto,setAuto]=useState(true);
 const config=useRef({motion,inView:inView&&sceneVisible,selected,auto});
 const active=knowledgeNodes[selected],ActiveIcon=icons[selected];
 const id=useId();
 useEffect(()=>{config.current={motion,inView:inView&&sceneVisible,selected,auto};wake.current();},[motion,inView,sceneVisible,selected,auto]);
 useEffect(()=>{
  const el=canvas.current;if(!el||!activated)return;
  const geometry=createKnowledgeGeometry();
  let disposed=false,frame=0,lastDraw=0;
  function schedule(){if(!disposed&&!frame)frame=requestAnimationFrame(draw);}
  function draw(time:number){
   frame=0;
   const settings=config.current;
   if(!renderer.current||document.hidden||!settings.inView){lastDraw=0;return;}
   const animate=settings.motion&&settings.auto&&!drag.current;
   if(animate&&lastDraw&&time-lastDraw<32){schedule();return;}
   if(animate&&lastDraw)angle.current.yaw=(angle.current.yaw+Math.min(.06,(time-lastDraw)/1000)*.17)%(Math.PI*2);
   lastDraw=time;
   renderer.current.draw({...angle.current,selected:settings.selected});
   if(nodeLabel.current&&el&&el.width&&el.height){
    const [x,y]=projectKnowledgePoint(geometry.nodes[settings.selected],angle.current.yaw,angle.current.pitch,el.width/el.height);
    nodeLabel.current.style.left=Math.max(12,Math.min(88,(x+1)*50))+'%';
    nodeLabel.current.style.top=Math.max(13,Math.min(82,(1-y)*50))+'%';
   }
   if(animate)schedule();
  }
  function initialize(){
   renderer.current?.dispose();renderer.current=createKnowledgeRenderer(el!,geometry);
   setStatus(renderer.current?'webgl':'fallback');lastDraw=0;schedule();
  }
  function lost(event:Event){event.preventDefault();renderer.current=null;lastDraw=0;setStatus('fallback');}
  function visibility(){lastDraw=0;schedule();}
  wake.current=schedule;
  el.addEventListener('webglcontextlost',lost);
  el.addEventListener('webglcontextrestored',initialize);
  document.addEventListener('visibilitychange',visibility);
  const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>schedule());
  observer?.observe(el);window.addEventListener('resize',schedule,{passive:true});
  initialize();
  return()=>{
   disposed=true;if(frame)cancelAnimationFrame(frame);wake.current=()=>{};
   observer?.disconnect();window.removeEventListener('resize',schedule);
   document.removeEventListener('visibilitychange',visibility);
   el.removeEventListener('webglcontextlost',lost);el.removeEventListener('webglcontextrestored',initialize);
   renderer.current?.dispose();renderer.current=null;
  };
 },[activated]);
 function rotate(yaw:number,pitch=0){
  setAuto(false);angle.current.yaw=(angle.current.yaw+yaw)%(Math.PI*2);
  angle.current.pitch=Math.max(-1.05,Math.min(1.05,angle.current.pitch+pitch));wake.current();
 }
 function start(event:PointerEvent<HTMLDivElement>){
  if(status!=='webgl'||event.pointerType==='touch'||event.button!==0)return;
  setAuto(false);drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};event.currentTarget.setPointerCapture(event.pointerId);
 }
 function move(event:PointerEvent<HTMLDivElement>){
  const previous=drag.current;if(!previous||previous.id!==event.pointerId)return;
  rotate((event.clientX-previous.x)*.008,(event.clientY-previous.y)*.006);
  drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};
 }
 function end(event:PointerEvent<HTMLDivElement>){
  if(drag.current?.id===event.pointerId)drag.current=null;
  if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
  wake.current();
 }
 function keyboard(event:KeyboardEvent<HTMLDivElement>){
  if(status!=='webgl')return;
  if(event.key==='ArrowLeft')rotate(-.25);
  else if(event.key==='ArrowRight')rotate(.25);
  else if(event.key==='ArrowUp')rotate(0,-.18);
  else if(event.key==='ArrowDown')rotate(0,.18);
  else if(event.key==='Home'){setAuto(false);angle.current={...initialAngle};wake.current();}
  else return;
  event.preventDefault();
 }
 return <div className="hu-universe">
  <div ref={scene} className="hu-scene" data-renderer={status} role="img" aria-label={imageLabel}>
   <div className="hu-scene-grid" aria-hidden="true"/>
   <div className="hu-canvas-wrap" aria-hidden="true" onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={()=>{drag.current=null;wake.current();}}>
    <StaticUniverse selected={selected}/><canvas ref={canvas} className="hu-canvas"/>{status==='webgl'&&<span ref={nodeLabel} className="hu-node-label">{active.label}</span>}
   </div>
   <div className="hu-scene-top"><span><i/> {status==='webgl'?'实时三维演示':'知识空间示意'}</span><span>KNOWLEDGE SPACE</span></div>
   <div className="hu-scene-bottom"><Layers3 size={17}/> 课程知识库 <span>·</span> 6 类知识来源与应用</div>
  </div>
  <div className="hu-controls" role="group" aria-label="知识空间旋转控制" onKeyDown={keyboard}>
   <span>{status==='webgl'?'拖动图形或使用方向键旋转':'静态示意图'}</span>
   <button type="button" disabled={status!=='webgl'||!motion} aria-pressed={auto&&motion} onClick={()=>setAuto(v=>!v)}>{auto&&motion?<Pause size={15}/>:<Play size={15}/>} {auto&&motion?'暂停旋转':'自动旋转'}</button>
   <button type="button" disabled={status!=='webgl'} onClick={()=>rotate(-.35)} aria-label="向左旋转知识空间">‹</button>
   <button type="button" disabled={status!=='webgl'} onClick={()=>rotate(.35)} aria-label="向右旋转知识空间">›</button>
   <button type="button" disabled={status!=='webgl'} onClick={()=>{setAuto(false);angle.current={...initialAngle};wake.current();}} aria-label="重置知识空间视角"><RotateCcw size={15}/></button>
  </div>
  <div className="hu-node-picker" role="group" aria-label="知识空间节点">{knowledgeNodes.map((node,i)=>{const Icon=icons[i];return <button type="button" key={node.label} aria-pressed={selected===i} aria-controls={id} onClick={()=>{setSelected(i);setAuto(false);}}><Icon size={15}/>{node.label}</button>;})}</div>
  <div id={id} className="hu-node-info" aria-live="polite"><span className="hu-node-icon"><ActiveIcon size={21}/></span><div><strong>{active.label}<small>{active.category==='source'?'知识来源':'学习应用'}</small></strong><p>{active.description}</p></div></div>
 </div>;
}
