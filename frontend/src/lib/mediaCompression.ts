const MIB=1024*1024;
const imageLimit=20*MIB;

function abort(signal?:AbortSignal){signal?.throwIfAborted();}
function dimensions(width:number,height:number,maxDimension:number){
 const ratio=Math.min(1,maxDimension/Math.max(width,height),Math.sqrt(32_000_000/(width*height)));
 return [Math.max(1,Math.floor(width*ratio)),Math.max(1,Math.floor(height*ratio))] as const;
}
function canvas(width:number,height:number){
 const output=document.createElement('canvas');output.width=width;output.height=height;return output;
}
function context(output:HTMLCanvasElement){
 const value=output.getContext('2d',{willReadFrequently:true});if(!value)throw new Error('无法处理图片。');
 value.imageSmoothingEnabled=true;value.imageSmoothingQuality='high';return value;
}
export async function fitAvif(width:number,height:number,maximum:number,preferLossless:boolean,encode:(quality:number,lossless?:boolean)=>Promise<Blob>,resize:(width:number,height:number)=>void,signal?:AbortSignal):Promise<Blob>{
 if(!Number.isSafeInteger(maximum)||maximum<1)throw new Error('附件大小限制无效。');
 const encodeChecked=async(quality:number,lossless=false)=>{
  abort(signal);
  const result=await encode(quality,lossless);
  abort(signal);
  return result;
 };
 for(let scale=0;scale<10;scale++){
  abort(signal);
  resize(width,height);
  if(preferLossless&&scale===0){
   const lossless=await encodeChecked(100,true);
   if(lossless.size<=maximum)return lossless;
  }
  const high=await encodeChecked(95);
  if(high.size<=maximum)return high;
  const low=await encodeChecked(25);
  if(low.size<=maximum){
   let best=low,lo=25,hi=95;
   while(hi-lo>5){
    const middle=Math.floor((lo+hi)/2),candidate=await encodeChecked(middle);
    if(candidate.size<=maximum){lo=middle;best=candidate;}else hi=middle;
   }
   return best;
  }
  if(width===1&&height===1)break;
  const ratio=Math.min(.8,Math.max(.35,Math.sqrt(maximum/low.size)*.9));
  width=Math.max(1,Math.floor(width*ratio));
  height=Math.max(1,Math.floor(height*ratio));
 }
 throw new Error(`AVIF 图片压缩后仍超过 ${maximum/MIB} MiB。`);
}
export async function encodeCanvasAvif(source:HTMLCanvasElement,maximum:number,preferLossless=false,signal?:AbortSignal):Promise<Blob>{
 abort(signal);
 if(!Number.isSafeInteger(maximum)||maximum<1)throw new Error('附件大小限制无效。');
 const worker=new Worker(new URL('./avifWorker.ts',import.meta.url),{type:'module'});
 const output=canvas(source.width,source.height);
 function encode(quality:number,lossless=false):Promise<Blob>{
  abort(signal);
  const pixels=context(output).getImageData(0,0,output.width,output.height);
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{cleanup();reject(new Error('图片编码超时，请尝试缩小原始图片。'));},300000);
   function cleanup(){clearTimeout(timer);signal?.removeEventListener('abort',cancel);worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;}
   function cancel(){cleanup();reject(new DOMException('操作已取消','AbortError'));}
   worker.onmessage=event=>{
    cleanup();
    if(event.data.result instanceof ArrayBuffer)resolve(new Blob([event.data.result],{type:'image/avif'}));
    else reject(new Error(event.data.error||'AVIF 编码失败。'));
   };
   worker.onerror=()=>{cleanup();reject(new Error('AVIF 编码器运行失败。'));};
   worker.onmessageerror=()=>{cleanup();reject(new Error('无法读取 AVIF 编码结果。'));};
   signal?.addEventListener('abort',cancel,{once:true});
   if(signal?.aborted){cancel();return;}
   try{worker.postMessage({pixels,quality,lossless},[pixels.data.buffer as ArrayBuffer]);}catch(error){cleanup();reject(error);}
  });
 }
 try{
  return await fitAvif(source.width,source.height,maximum,preferLossless,encode,(width,height)=>{
   output.width=width;output.height=height;context(output).drawImage(source,0,0,width,height);
  },signal);
 }finally{worker.terminate();output.width=output.height=0;}
}
export async function compressImage(file:File,maximum:number,preferLossless=false,signal?:AbortSignal,maxDimension=16383):Promise<File>{
 abort(signal);
 const limit=Math.min(maximum,imageLimit);
 const bitmap=await createImageBitmap(file);
 let output:HTMLCanvasElement|undefined;
 try{
  abort(signal);
  const [width,height]=dimensions(bitmap.width,bitmap.height,maxDimension);
  if(file.type==='image/avif'&&/\.avif$/i.test(file.name)&&file.size<=limit&&width===bitmap.width&&height===bitmap.height)return file;
  output=canvas(width,height);
  context(output).drawImage(bitmap,0,0,width,height);
  const blob=await encodeCanvasAvif(output,limit,preferLossless,signal);
  abort(signal);
  return new File([blob],file.name.replace(/\.[^.]+$/,'')+'.avif',{type:'image/avif',lastModified:file.lastModified});
 }finally{bitmap.close();if(output)output.width=output.height=0;}
}
export async function prepareMedia(file:File,maximum:number,preferLossless=false,signal?:AbortSignal,onProgress?:(value:number)=>void):Promise<File>{
 abort(signal);
 if(/^image\//i.test(file.type)||/\.(avif|jpe?g|png|webp|gif|bmp|tiff?|heic|heif|ico|svg)$/i.test(file.name))return compressImage(file,maximum,preferLossless,signal);
 if(file.size<=maximum)return file;
 const {encodeVideoInWorkspace}=await import('./browserEncodingClient');
 const active=signal??new AbortController().signal;
 let crf=Math.min(55,Math.max(18,Math.round(18+6*Math.log2(file.size/maximum))));
 for(let attempt=0;attempt<5;attempt++){
  const output=await encodeVideoInWorkspace(file,crf,5,onProgress??(()=>{}),active);
  abort(signal);
  if(output.size<=maximum)return output;
  if(crf===63)break;
  crf=Math.min(63,crf+Math.max(5,Math.ceil(6*Math.log2(output.size/maximum))));
 }
 throw new Error(`视频压缩后仍超过 ${maximum/MIB} MiB。`);
}
