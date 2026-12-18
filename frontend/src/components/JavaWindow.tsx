export default function JavaWindow({png}:{png?:unknown}){
 if(typeof png!=='string'||png.length>16*1024*1024||!png.startsWith('iVBORw0KGgo')||png.length%4!==0||/[^A-Za-z0-9+/=]/.test(png))return null;
 return <figure style={{margin:'12px 0'}}>
  <figcaption>Java 程序窗口</figcaption>
  <img src={`data:image/png;base64,${png}`} alt="Java 程序运行时的窗口截图" loading="lazy" style={{maxWidth:'100%',height:'auto'}}/>
 </figure>;
}
