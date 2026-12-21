import {useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import UploadPicker from '../src/components/UploadPicker';
import '../src/style.css';
import '../src/workspace-theme.css';
import './upload_picker_mock.css';
function App(){
 const [received,setReceived]=useState<Record<string,string[]>>({});
 const [disabled,setDisabled]=useState(false);
 const [dark,setDark]=useState(false);
 function select(key:string,files:File[]){setReceived(old=>({...old,[key]:[...(old[key]??[]),...files.map(f=>f.name)]}));}
 function summary(key:string){return received[key]?.length?received[key].at(-1):undefined}
 useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light';},[dark]);
 return <main className="workspace upload-fixture">
  <header><h1>文件上传</h1><div className="actions"><button className="secondary" type="button" onClick={()=>setDark(!dark)}>切换主题</button><button className="secondary" type="button" onClick={()=>setDisabled(!disabled)}>切换禁用</button></div></header>
  <div className="fixture-grid">
   <section className="panel" data-testid="document"><h2>课程文档</h2><UploadPicker label="上传文档" description="选择或拖入单个文档；文件大小与类型按系统限制校验。" disabled={disabled} drop onFiles={f=>select('document',f)} selectedSummary={summary('document')}/>
    <div className="upload-transfer"><div className="upload-transfer-meta"><span role="status">实验讲义.pdf · 上传 64%</span><progress max={100} value={64} aria-label="上传进度"/></div><div className="upload-transfer-actions"><button className="secondary">取消上传</button></div></div>
   </section>
   <section className="panel" data-testid="video"><h2>课程视频</h2><UploadPicker label="视频文件" buttonLabel="选择视频文件" description="支持 MP4、WebM 和 MOV。选择或拖入单个视频，确认参数后再上传。" accept=".mp4,.webm,.mov" disabled={disabled} drop onFiles={f=>select('video',f)} selectedSummary={summary('video')}/></section>
   <section className="panel" data-testid="images"><h2>正文图片</h2><UploadPicker label="选择图片" buttonLabel="选择图片文件" inputLabel="本地图片文件" description="选择或拖入本地图片，确认后上传。" accept="image/png,image/jpeg" multiple disabled={disabled} drop onFiles={f=>select('images',f)} selectedSummary={summary('images')??'尚未选择图片'}/></section>
   <section className="panel" data-testid="compact"><h2>普通实验文件导入</h2><UploadPicker label="导入源码 / ZIP" accept=".java,.zip" multiple compact drop={false} disabled={disabled} onFiles={f=>select('compact',f)}/></section>
  </div>
  <pre id="received">{JSON.stringify(received)}</pre>
 </main>
}
createRoot(document.getElementById('root')!).render(<App/>);
