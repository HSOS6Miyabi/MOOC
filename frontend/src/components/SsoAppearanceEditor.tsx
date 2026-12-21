import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {request} from '../lib/api';
import {appearanceColors,defaultSsoBackground,defaultSsoForeground,parseAppearances,validColor,validLogo,type SsoAppearance,type SsoProtocol} from '../lib/loginAppearance';
import {LoginProviderButton} from '../screens/LoginPage';
import {ErrorMessage} from './ui';
import UploadPicker from './UploadPicker';

type Source={key:string;label:string;protocol:SsoProtocol;enabled:boolean};
type Provider={id:string;label:string;protocol:SsoProtocol|'ldap';enabled:boolean};
function casEntries(raw:string,defaultEnabled:boolean):Source[]{
 const entries:Source[]=[{key:'cas:default',label:'统一身份认证登录',protocol:'cas',enabled:defaultEnabled}];
 try{
  const parsed=JSON.parse(raw||'[]');
  if(Array.isArray(parsed))for(const source of parsed){
   if(source&&typeof source.id==='string'&&/^[a-z0-9-]{1,40}$/.test(source.id)&&source.id!=='default'&&typeof source.label==='string')entries.push({key:'cas:'+source.id,label:source.label,protocol:'cas',enabled:source.enabled!==false});
  }
 }catch{}
 return entries;
}

async function prepareLogo(file:File,signal:AbortSignal){
 if(!/^image\//.test(file.type)||file.size>10*1024*1024)throw new Error('请选择不超过 10 MiB 的图片文件。');
 const {compressImage}=await import('../lib/mediaCompression');
 let source=file;
 if(file.type==='image/svg+xml'||/\.svg$/i.test(file.name)){
  const url=URL.createObjectURL(file);
  try{
   const img=new Image();
   await new Promise<void>((resolve,reject)=>{img.onload=()=>resolve();img.onerror=()=>reject(new Error('无法读取 SVG 图片。'));img.src=url;});
   signal.throwIfAborted();
   const ratio=Math.min(1,512/Math.max(img.naturalWidth,img.naturalHeight));
   const canvas=document.createElement('canvas');
   canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));
   canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
   const context=canvas.getContext('2d');if(!context)throw new Error('无法处理图片。');
   context.drawImage(img,0,0,canvas.width,canvas.height);
   const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('无法转换 SVG 图片。')),'image/png'));
   source=new File([blob],'logo.png',{type:'image/png'});
  }finally{URL.revokeObjectURL(url);}
 }
 const image=await compressImage(source,64*1024,false,signal,512);
 signal.throwIfAborted();
 return await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('无法读取图片。'));reader.readAsDataURL(image);});
}

export default function SsoAppearanceEditor({raw,casSources,defaultCasEnabled,disabled,onChange,onReadingChange}:{raw:string;casSources:string;defaultCasEnabled:boolean;disabled:boolean;onChange:(value:string)=>void;onReadingChange:(reading:boolean)=>void}){
 const [providers,setProviders]=useState<Provider[]>([]),[selected,setSelected]=useState('cas:default'),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState(''),[error,setError]=useState(''),[reading,setReading]=useState(false),[reload,setReload]=useState(0);
 const activeRead=useRef<AbortController|null>(null);
 const logoButton=useRef<HTMLButtonElement>(null),restoreLogoFocus=useRef(false);
 useLayoutEffect(()=>{
  if(reading){
   const changedFocus=(event:FocusEvent)=>{if(event.target!==logoButton.current&&event.target!==document.body)restoreLogoFocus.current=false;};
   document.addEventListener('focusin',changedFocus);
   return()=>document.removeEventListener('focusin',changedFocus);
  }
  if(!restoreLogoFocus.current)return;
  restoreLogoFocus.current=false;
  if(document.activeElement===document.body&&logoButton.current&&!logoButton.current.disabled)logoButton.current.focus();
 },[reading]);
 const latest=useRef({raw,onChange});latest.current={raw,onChange};
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setLoadError('');
  void request<{items:Provider[]}>('/admin/identity-providers','GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setProviders(value.items);}).catch(e=>{if(!controller.signal.aborted)setLoadError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[reload]);
 useEffect(()=>()=>{activeRead.current?.abort();onReadingChange(false);},[onReadingChange]);
 const appearances=parseAppearances(raw);
 const sources=[...casEntries(casSources,defaultCasEnabled),...providers.filter((p):p is Provider&{protocol:SsoProtocol}=>p.protocol!=='ldap').map(p=>({key:'federation:'+p.id,label:p.label,protocol:p.protocol,enabled:p.enabled}))];
 if(!loading&&!loadError)for(const key of Object.keys(appearances))if(!sources.some(source=>source.key===key))sources.push({key,label:'已移除认证源（'+key+'）',protocol:key.startsWith('cas:')?'cas':'oidc',enabled:false});
 const source=sources.find(item=>item.key===selected)??sources[0];
 const value=appearances[source.key]??{};
 const colors=appearanceColors(value);
 const validColors=(!value.background||validColor(value.background))&&(!value.foreground||validColor(value.foreground));
 function update(key:string,patch:Partial<SsoAppearance>|null){
  const next=parseAppearances(latest.current.raw);
  if(patch===null)delete next[key];
  else{
   const merged={...next[key],...patch};
   const filtered=Object.fromEntries(Object.entries(merged).filter(([,v])=>v!==''));
   if(Object.keys(filtered).length)next[key]=filtered;else delete next[key];
  }
  const serialized=JSON.stringify(next);
  latest.current={...latest.current,raw:serialized};
  latest.current.onChange(serialized);
 }
 async function upload(file:File|undefined){
  if(!file||reading||disabled)return;
  restoreLogoFocus.current=document.activeElement===logoButton.current;
  const controller=new AbortController();activeRead.current=controller;
  const key=source.key;setError('');setReading(true);onReadingChange(true);
  try{
   const logo=await prepareLogo(file,controller.signal);
   if(!controller.signal.aborted&&activeRead.current===controller)update(key,{logo});
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
  finally{if(activeRead.current===controller){activeRead.current=null;if(!controller.signal.aborted){setReading(false);onReadingChange(false);}}}
 }
 function colorField(name:string,key:'background'|'foreground',fallback:string){
  const current=value[key]??'';
  return <div className="sso-color-field"><label>{name}<input type="text" value={current} maxLength={7} pattern="#[0-9a-fA-F]{6}" placeholder={fallback} disabled={disabled||reading} onChange={e=>update(source.key,{[key]:e.target.value})}/></label><input aria-label={name+'选色器'} type="color" value={validColor(current)?current:fallback} disabled={disabled||reading} onChange={e=>update(source.key,{[key]:e.target.value})}/></div>;
 }
 return <section className="sso-appearance-editor" aria-label="单点登录按钮外观">
  <p className="muted">每个认证源可独立设置按钮名称、机构 Logo、背景颜色和文字颜色。修改后点击“保存运行配置”。</p>
  <label>认证源<select aria-label="认证源" value={source.key} disabled={disabled||reading} onChange={e=>{setSelected(e.target.value);setError('');}}>{sources.map(s=><option key={s.key} value={s.key}>{s.label}（{s.protocol.toUpperCase()} · {s.enabled?'已启用':'未启用'}）</option>)}</select></label>
  {loading&&<p role="status" className="muted">正在读取其他认证源…</p>}
  <ErrorMessage message={loadError}/>{loadError&&<button type="button" className="secondary" disabled={disabled} onClick={()=>setReload(v=>v+1)}>重新读取认证源</button>}
  <label>按钮显示名称<input maxLength={100} value={value.label??''} placeholder={source.label} disabled={disabled||reading} onChange={e=>update(source.key,{label:e.target.value})}/></label>
  <div className="form-grid">
   {colorField('按钮背景颜色','background',defaultSsoBackground)}
   {colorField('按钮文字颜色','foreground',defaultSsoForeground)}
  </div>
  <UploadPicker label="机构 Logo" buttonRef={logoButton} buttonLabel="选择 Logo" accept="image/*,.svg" disabled={disabled||reading} drop={false} onFiles={files=>{void upload(files[0]);}}/>
  <p className="muted">支持浏览器可解码的 PNG、WebP、AVIF、SVG 等图片，转换为最长边 512 像素、不超过 64 KiB 的 AVIF 图片。</p>
  {reading&&<p role="status">正在处理 Logo…</p>}
  {validLogo(value.logo)&&<button type="button" className="secondary" disabled={disabled||reading} onClick={()=>update(source.key,{logo:''})}>移除 Logo</button>}
  <ErrorMessage message={error}/>
  <div className="sso-appearance-preview">
   <strong>登录按钮实时预览</strong>
   <div className="login-page"><div className="landing-login-card"><LoginProviderButton preview label={source.label} protocol={source.protocol} href="#" disabled={false} appearance={value}/></div></div>
   <p className={validColors&&colors.contrast>=4.5?'muted':'error'} role="status">{!validColors?'请输入有效的 #RRGGBB 颜色。':('文字与背景对比度：'+colors.contrast.toFixed(2)+':1'+(colors.contrast<4.5?'，须达到 4.5:1 方可保存。':''))}</p>
  </div>
  <button type="button" className="secondary" disabled={disabled||reading||!Object.keys(value).length} onClick={()=>update(source.key,null)}>恢复默认样式</button>
 </section>;
}
