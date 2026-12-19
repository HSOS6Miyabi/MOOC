import {markdownImageUrl} from './markdownImageUrl.ts';

/** Same-origin asset links remain stable; a proxy retry covers CORS or expired S3 links. */
export function proxyAssetUrl(source:string):string|null {
 try{
  const url=new URL(source,window.location.origin);
  if(url.origin!==window.location.origin||!url.pathname.startsWith('/api/v1/assets/')||url.searchParams.get('proxy')==='1')return null;
  url.searchParams.set('proxy','1');return url.pathname+url.search;
 }catch{return null;}
}
export function retryAssetMedia(element:HTMLImageElement|HTMLVideoElement|HTMLTrackElement){
 const source=element.getAttribute('src')||'',proxy=proxyAssetUrl(source);
 if(proxy)element.src=proxy;
}
export function assetHtml(html:string,externalImages=false):string {
 const template=document.createElement('template');template.innerHTML=html;
 for(const image of template.content.querySelectorAll('img')){
  const source=image.getAttribute('src')||'';
  const safe=markdownImageUrl(source,externalImages);
  image.removeAttribute('srcset');
  if(!safe){image.removeAttribute('src');continue;}
  if(proxyAssetUrl(safe))image.crossOrigin='anonymous';
  else image.referrerPolicy='no-referrer';
  image.src=safe;
 }
 return template.innerHTML;
}

export function mediaRetryPosition(previous:number|null,media:Pick<HTMLVideoElement,'currentTime'|'readyState'>):number|null{
 if(previous!==null)return previous;
 const {currentTime,readyState}=media;
 return Number.isFinite(currentTime)&&currentTime>=0&&(readyState>0||currentTime>0)?currentTime:null;
}
