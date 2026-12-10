export function pdfCanvasSize(width:number,height:number,deviceScale:number):{width:number;height:number;transform:[number,number,number,number,number,number]}{
 if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('文档页面尺寸无效。');
 const requested=Number.isFinite(deviceScale)&&deviceScale>0?Math.min(2,deviceScale):1;
 const scale=Math.min(requested,8192/width,8192/height,Math.sqrt(16_000_000/width/height));
 const backingWidth=Math.max(1,Math.floor(width*scale)),backingHeight=Math.max(1,Math.floor(height*scale));
 return {width:backingWidth,height:backingHeight,transform:[backingWidth/width,0,0,backingHeight/height,0,0]};
}
