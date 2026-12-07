import {encode} from '@jsquash/avif';

self.onmessage=async(event:MessageEvent<{pixels:ImageData;quality:number;lossless:boolean}>)=>{
 try{
  const {pixels,quality,lossless}=event.data;
  const result=await encode(pixels,{quality,qualityAlpha:quality,speed:6,lossless});
  self.postMessage({result},{transfer:[result]});
 }catch(error){
  self.postMessage({error:error instanceof Error?error.message:'AVIF 编码失败'});
 }
};
