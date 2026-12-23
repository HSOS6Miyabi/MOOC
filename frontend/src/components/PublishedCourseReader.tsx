import {useEffect,useId,useState,type ReactNode} from 'react';
import Markdown,{defaultUrlTransform} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import CourseVideoPlayer from './CourseVideoPlayer';
import {ResizableCourseText,ResizableCourseVideo} from './EmbeddedViewportResize';
import CourseWorksheetPreview from './CourseWorksheetPreview';
import CourseDocumentViewer from './CourseDocumentViewer';
import {isPowerPointMediaType} from './PowerPointPresentation';
import PublishedCourseCodeBlock from './PublishedCourseCodeBlock';
import type {JavaFile} from './JavaFileWorkspace';
import {request,type Asset} from '../lib/api';
import {isCourseAttachmentMedia,isCourseAttachmentName} from '../lib/courseBlocks';
import {retryAssetMedia} from '../lib/assetMedia';
import {markdownImageUrl} from '../lib/markdownImageUrl';
import './published-course-reader.css';

type BlockBase={id:string;title?:string|null};
type TextBlock=BlockBase&{kind:'markdown';markdown:string};
type AssetBlock=BlockBase&{kind:'document'|'attachment';asset_id:string};
type VideoBlock=BlockBase&{kind:'video';asset_id?:string|null;url?:string|null;subtitle_asset_id?:string|null};
type CodeBlock=BlockBase&{kind:'code';files:JavaFile[];language?:string|null;entrypoint?:string|null};
export type PublishedCourseBlock=TextBlock|AssetBlock|VideoBlock|CodeBlock;

export function hasPublishedCourseBlocks(value:unknown):value is PublishedCourseBlock[]{return Array.isArray(value);}

const blockTitles={markdown:'正文',video:'视频',document:'文档',attachment:'附件',code:'代码练习'};
function assetPath(id?:string|null){
 return id&&/^[a-z0-9_-]{1,96}$/i.test(id)?`/api/v1/assets/${id}`:null;
}

function PublishedMarkdown({markdown,allowExternalImages}:{markdown:string;allowExternalImages:boolean}){
 return <div className="markdown-body"><Markdown skipHtml remarkPlugins={[remarkGfm]}
  urlTransform={(url,key)=>key==='src'?(markdownImageUrl(url,allowExternalImages)??''):defaultUrlTransform(url)}
  components={{
   img:({node,src,alt})=>{
    if(typeof src!=='string'||!src)return <span>{alt}</span>;
    const owned=src.startsWith('/api/v1/assets/');
    return <img src={src} alt={alt??''} loading="lazy" crossOrigin={owned?'anonymous':undefined}
     referrerPolicy={owned?undefined:'no-referrer'} onError={owned?event=>retryAssetMedia(event.currentTarget):undefined}/>;
   },
   a:({node,href,children})=>href?<a href={href} rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
  }}>{markdown}</Markdown></div>;
}

type BlockMedia={state:'loading'}|{state:'unavailable'}|{state:'ready';asset:Asset};
function useAssetMetadata(id:string){
 const [revision,refresh]=useState(0),[value,setValue]=useState<BlockMedia>({state:'loading'});
 useEffect(()=>{
  if(!assetPath(id)){setValue({state:'unavailable'});return;}
  const abort=new AbortController();
  setValue({state:'loading'});
  void request<Asset>(`/assets/${id}/metadata`,'GET',undefined,abort.signal).then(asset=>{
   if(!abort.signal.aborted)setValue(asset.id===id?{state:'ready',asset}:{state:'unavailable'});
  }).catch(()=>{if(!abort.signal.aborted)setValue({state:'unavailable'});});
  return()=>abort.abort();
 },[id,revision]);
 return {value,retry:()=>refresh(n=>n+1)};
}

function MediaUnavailable({retry,message='暂时无法查看此文件。'}:{retry:()=>void;message?:string}){
 return <div className="published-media-state"><p role="status">{message}</p><button type="button" className="secondary" onClick={retry}>重试</button></div>;
}

function UploadedVideo({id,subtitleId,title,allowDownload,allowCompatibility}:{
 id:string;subtitleId?:string|null;title:string;allowDownload:boolean;allowCompatibility:boolean;
}){
 const {value,retry}=useAssetMetadata(id);
 const mediaUrl=assetPath(id),verifiedSubtitle=assetPath(subtitleId)?subtitleId:null;
 if(value.state==='loading')return <p className="muted" role="status">正在读取视频状态…</p>;
 if(!mediaUrl||value.state!=='ready'||value.asset.state!=='ready'||!value.asset.media_type?.startsWith('video/'))return <MediaUnavailable retry={retry}/>;
 return <>
  <CourseVideoPlayer key={id} assetId={id} subtitleId={verifiedSubtitle} title={title} codec={value.asset.metadata?.codec}
   allowCompatibility={allowCompatibility} showReload/>
  {allowDownload&&<a className="text-button" href={mediaUrl} target="_blank" rel="noopener noreferrer">查看视频原文件</a>}
 </>;
}

function safeVideoLink(value?:string|null){
 if(!value)return null;
 try{
  const url=new URL(value);
  return ((url.protocol==='https:'||url.protocol==='http:')&&!url.username&&!url.password)?url:null;
 }catch{return null;}
}
function LinkedVideo({href,title}:{href?:string|null;title:string}){
 const [show,setShow]=useState(false),[failed,setFailed]=useState(false);
 const url=safeVideoLink(href);
 if(!url)return <p role="status">此视频没有可用的外部链接。</p>;
 const direct=url.protocol==='https:'&&/\.(?:mp4|webm|og[gv])$/i.test(url.pathname);
 return <div className="published-media-state">
  {direct&&(!show?<button type="button" className="secondary" onClick={()=>setShow(true)}>加载外部视频</button>:
   !failed&&<ResizableCourseVideo label={title+'视频高度'}><video className="course-video" src={url.href} controls playsInline preload="none" crossOrigin="anonymous" aria-label={title} onError={()=>setFailed(true)}/></ResizableCourseVideo>)}
  <p className="muted">{failed?'外部站点不支持页内播放。':'此视频由外部网站提供。'}</p>
  <a href={url.href} target="_blank" rel="noopener noreferrer">打开外部视频（新标签页）</a>
 </div>;
}

function ordinaryAttachmentDownloadName(name?:string){
 if(typeof name!=='string'||name.length>255||name!==name.trim()||name.startsWith('.')||
    !isCourseAttachmentName(name)||/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name)||
    /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[ .]|$)/i.test(name))return '';
 return name;
}

function UploadedAttachment({id,position}:{id:string;position:number}){
 const {value,retry}=useAssetMetadata(id),url=assetPath(id);
 if(value.state==='loading')return <p className="muted" role="status">正在读取附件状态…</p>;
 if(!url||value.state!=='ready')return <MediaUnavailable retry={retry} message="暂时无法读取附件状态。"/>;
 if(value.asset.state==='failed')return <MediaUnavailable retry={retry} message="附件处理失败，请联系教师。"/>;
 if(value.asset.state!=='ready')return <MediaUnavailable retry={retry} message="附件尚未准备好，请稍后重试。"/>;
 if(!isCourseAttachmentMedia(value.asset.media_type))return <MediaUnavailable retry={retry} message="此附件格式暂不支持下载。"/>;
 const safeName=ordinaryAttachmentDownloadName(value.asset.name);
 return <div className="published-media-state"><p>{value.asset.name||'普通附件'}</p>
  <a className="text-button" href={url+'?proxy=1'} download={safeName} aria-label={'下载附件：'+(safeName||'未命名文件')+'（第 '+position+' 个内容块）'}>下载附件</a>
 </div>;
}

function UploadedDocument({id,title,allowDownload}:{id:string;title:string;allowDownload:boolean}){
 const {value,retry}=useAssetMetadata(id),mediaUrl=assetPath(id);
 if(value.state==='loading')return <p className="muted" role="status">正在读取文档状态…</p>;
 if(!mediaUrl||value.state!=='ready'||value.asset.state==='failed')return <MediaUnavailable retry={retry}/>;
 if(value.asset.state!=='ready')return <div className="published-media-state">
  <p role="status">正在准备文档预览。</p><button type="button" className="secondary" onClick={retry}>刷新状态</button>
 </div>;
 const kind=value.asset.media_type==='application/pdf'?'pdf':isPowerPointMediaType(value.asset.media_type)?'ppt':'office';
 const previewUrl=value.asset.preview_ready?mediaUrl+'/preview':null;
 return <>
  <CourseWorksheetPreview key={id} previews={value.asset.metadata?.worksheet_previews}/>
  <CourseDocumentViewer src={kind==='pdf'?(previewUrl??''):mediaUrl} title={title} kind={kind}
   previewSrc={previewUrl} downloadUrl={allowDownload?mediaUrl:null}/>
 </>;
}

type Props={
 blocks:readonly PublishedCourseBlock[];userId?:string|null;courseId:string;contentRevision:number;
 allowDownload:boolean;allowExternalImages?:boolean;allowCompatibility?:boolean;legacyVideo?:ReactNode;onReadingScroll?:()=>void;
};

function CourseBlockSection({block,title,children}:{block:PublishedCourseBlock;title:string;children:ReactNode}){
 const heading=useId();
 return <section className="published-course-block" data-course-block={block.kind} data-block-id={block.id} aria-labelledby={heading}>
  <h2 id={heading}>{title}</h2>{children}
 </section>;
}

export default function PublishedCourseReader({blocks,userId,courseId,contentRevision,allowDownload,allowExternalImages=false,allowCompatibility=false,legacyVideo,onReadingScroll}:Props){
 if(blocks.length===0)return <p className="muted">这一节暂未添加内容。</p>;
 const seen=new Set<string>();
 return <div className="published-course-reader">{blocks.map(block=>{
  if(!block||!Object.hasOwn(blockTitles,block.kind)||typeof block.id!=='string'||!block.id||seen.has(block.id))return null;
  seen.add(block.id);
  const title=block.title?.trim()||blockTitles[block.kind];
  let contents:ReactNode;
  switch(block.kind){
   case 'markdown': contents=<ResizableCourseText title={title} onReadingScroll={onReadingScroll}><PublishedMarkdown markdown={block.markdown} allowExternalImages={allowExternalImages}/></ResizableCourseText>;break;
   case 'video': contents=legacyVideo??(block.asset_id?<UploadedVideo key={block.asset_id} id={block.asset_id} subtitleId={block.subtitle_asset_id} title={title} allowDownload={allowDownload} allowCompatibility={allowCompatibility}/>:<LinkedVideo key={block.url} href={block.url} title={title}/>);break;
   case 'attachment': contents=allowDownload&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(block.asset_id)?
    <UploadedAttachment key={block.asset_id} id={block.asset_id} position={seen.size}/>:<p role="status">{allowDownload?'附件不可用。':'此集合不允许下载附件。'}</p>;break;
   case 'document': contents=<UploadedDocument key={block.asset_id} id={block.asset_id} title={title} allowDownload={allowDownload}/>;break;
   case 'code': contents=Array.isArray(block.files)&&block.files.length>0?<PublishedCourseCodeBlock
    identity={{userId,courseId,contentRevision,blockId:block.id}} original={block.files} language={block.language} title={title}
    entrypoint={block.entrypoint}/>:<p role="status">此代码块没有可编辑的文件。</p>;break;
  }
  return <CourseBlockSection key={block.id} block={block} title={title}>{contents}</CourseBlockSection>;
 })}</div>;
}
