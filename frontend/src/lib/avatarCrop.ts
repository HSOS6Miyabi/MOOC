export const AVATAR_SIZE=512;
export type Crop={zoom:number;x:number;y:number};
export const initialCrop:Crop={zoom:1,x:50,y:50};
export function cropRect(width:number,height:number,crop:Crop){
 const side=Math.min(width,height)/Math.max(1,crop.zoom);
 const clamp=(n:number)=>Math.min(100,Math.max(0,n))/100;
 return {x:(width-side)*clamp(crop.x),y:(height-side)*clamp(crop.y),side};
}
function canvas(size:number){
 const value=document.createElement('canvas');
 value.width=value.height=size;
 return value;
}
function context(value:HTMLCanvasElement){
 const ctx=value.getContext('2d');
 if(!ctx)throw new Error('当前浏览器无法处理头像图片。');
 ctx.imageSmoothingEnabled=true;
 ctx.imageSmoothingQuality='high';
 return ctx;
}
export function renderCrop(image:HTMLImageElement,crop:Crop,output:HTMLCanvasElement){
 const {x,y,side}=cropRect(image.naturalWidth,image.naturalHeight,crop);
 const size=output.width;
 let source:CanvasImageSource=image;
 let sx=x,sy=y,sw=side;
 // Reduce large crops in stages, retaining high-quality interpolation at each step.
 while(sw>size*2){
  const intermediate=canvas(Math.max(size,Math.ceil(sw/2)));
  context(intermediate).drawImage(source,sx,sy,sw,sw,0,0,intermediate.width,intermediate.height);
  if(source!==image){const previous=source as HTMLCanvasElement;previous.width=previous.height=0;}
  source=intermediate;sx=sy=0;sw=intermediate.width;
 }
 const ctx=context(output);
 ctx.clearRect(0,0,size,size);
 ctx.drawImage(source,sx,sy,sw,sw,0,0,size,size);
 if(source!==image){const previous=source as HTMLCanvasElement;previous.width=previous.height=0;}
}
export async function avatarFile(image:HTMLImageElement,crop:Crop){
 const output=canvas(AVATAR_SIZE);
 renderCrop(image,crop,output);
 try{
  const blob=await new Promise<Blob|null>(resolve=>output.toBlob(resolve,'image/webp',.96));
  if(blob?.type==='image/webp')return new File([blob],'avatar.webp',{type:'image/webp'});
  const png=await new Promise<Blob|null>(resolve=>output.toBlob(resolve,'image/png'));
  if(!png)throw new Error('头像编码失败，请重新选择图片。');
  return new File([png],'avatar.png',{type:'image/png'});
 }finally{output.width=output.height=0;}
}
