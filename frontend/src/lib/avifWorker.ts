import {encode} from '@jsquash/avif';

const workerScope=self as unknown as {onmessage:((event:MessageEvent<{pixels:ImageData;quality:number;lossless:boolean}>)=>void)|null;postMessage:(message:unknown,transfer?:Transferable[])=>void};
workerScope.onmessage=async(event:MessageEvent<{pixels:ImageData;quality:number;lossless:boolean}>)=>{
 try{
  const {pixels,quality,lossless}=event.data;
  const result=await encode(pixels,{quality,qualityAlpha:quality,speed:6,lossless});
  workerScope.postMessage({result},[result]);
 }catch(error){
  workerScope.postMessage({error:error instanceof Error?error.message:'AVIF 编码失败'});
 }
};
