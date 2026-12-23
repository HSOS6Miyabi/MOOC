import {useRef,useState} from 'react';
import {EmbeddedHeightGrip,useEmbeddedViewportHeight} from './EmbeddedViewportResize';

function ResizableWindowImage({png}:{png:string}){
 const target=useRef<HTMLDivElement>(null),height=useEmbeddedViewportHeight(),[loaded,setLoaded]=useState<string|null>(null);
 const src=`data:image/png;base64,${png}`,ready=loaded===png,custom=ready&&height.height!==null;
 return <figure style={{margin:'12px 0'}}>
  <figcaption>Java 程序窗口</figcaption>
  <div ref={target} className="java-window-viewport" role="region" aria-label="程序窗口截图显示区"
   style={custom?{...height.style,display:'flex',alignItems:'center',justifyContent:'center',minWidth:0}:undefined}>
   <img src={src} alt="Java 程序运行时的窗口截图" loading="lazy"
    onLoad={event=>{const image=event.currentTarget;if(image.currentSrc===src&&image.naturalWidth>0&&image.naturalHeight>0)setLoaded(png);}}
    onError={event=>{if(event.currentTarget.currentSrc===src)setLoaded(null);}} style={{maxWidth:'100%',height:'auto',...(custom?{maxHeight:'100%',objectFit:'contain'}:{})}}/>
  </div>
  {ready&&<EmbeddedHeightGrip target={target} state={height} label="调整程序窗口截图高度" observeKey={png}/>}
 </figure>;
}

export default function JavaWindow({png}:{png?:unknown}){
 if(typeof png!=='string'||png.length>16*1024*1024||!png.startsWith('iVBORw0KGgo')||png.length%4!==0||/[^A-Za-z0-9+/=]/.test(png))return null;
 return <ResizableWindowImage png={png}/>;
}
