export const videoUploadAccept='.mp4,.webm,.mov,video/mp4,video/webm,video/quicktime';
export const x264Presets=['ultrafast','superfast','veryfast','faster','fast','medium','slow','slower','veryslow'];
export const nvencPresets=['p1','p2','p3','p4','p5','p6','p7'];
export const encoderLabels:Record<string,string>={'libvpx-vp9':'WebM / VP9','libx264':'H.264 / CPU 兼容编码','h264_nvenc':'H.264 / NVIDIA','hevc_nvenc':'HEVC / NVIDIA'};

export type EncodingTemplate={
 name:string;method:'server'|'browser';encoder:string;crf:number;effort:number;cq:number;x264Preset:string;nvencPreset:string;
};

export function supportedVideoFilename(name:string):boolean{return /\.(mp4|webm|mov)$/i.test(name);}
function integer(value:unknown,min:number,max:number):value is number{
 return typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max;
}

export function validEncodingParameters(value:Omit<EncodingTemplate,'name'>):boolean{
 if(value.method!=='browser'&&value.method!=='server')return false;
 if(!Object.hasOwn(encoderLabels,value.encoder)||(value.method==='browser'&&value.encoder!=='libvpx-vp9'))return false;
 if(value.encoder==='libvpx-vp9')return integer(value.crf,0,63)&&integer(value.effort,0,5);
 if(value.encoder==='libx264')return integer(value.crf,0,51)&&x264Presets.includes(value.x264Preset);
 return integer(value.cq,0,51)&&nvencPresets.includes(value.nvencPreset);
}

export function parseEncodingTemplates(raw:string|null):EncodingTemplate[]{
 let parsed:unknown;
 try{parsed=JSON.parse(raw??'[]');}catch{return [];}
 if(!Array.isArray(parsed))return [];
 const templates=new Map<string,EncodingTemplate>();
 for(const item of parsed){
  if(!item||typeof item!=='object'||typeof item.name!=='string'||!item.name.trim()||typeof item.encoder!=='string'||!['browser','server'].includes(item.method))continue;
  const template:EncodingTemplate={
   name:item.name.trim(),method:item.method,encoder:item.encoder,
   crf:integer(item.crf,0,63)?item.crf:24,effort:integer(item.effort,0,5)?item.effort:2,
   cq:integer(item.cq,0,51)?item.cq:20,x264Preset:x264Presets.includes(item.x264Preset)?item.x264Preset:'medium',
   nvencPreset:nvencPresets.includes(item.nvencPreset)?item.nvencPreset:'p6'
  };
  if(template.encoder==='libx264')template.crf=Math.min(51,template.crf);
  if(validEncodingParameters(template))templates.set(template.name,template);
 }
 return [...templates.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
}
