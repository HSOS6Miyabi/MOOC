async function bounded<T>(work:Promise<T>,milliseconds:number,message:string):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),milliseconds);})]);}
  finally{if(timer!==undefined)clearTimeout(timer);}
}

export type BrowserVp9Profile={
  crf:number;
  effort:number;
  hardwareAcceleration:'no-preference'|'prefer-hardware'|'prefer-software';
};

export function browserVp9Profile(crf:number,effort:number):BrowserVp9Profile{
  if(!Number.isInteger(crf)||crf<0||crf>63)throw new Error('CRF 应在 0 至 63 之间。');
  if(!Number.isInteger(effort)||effort<0||effort>5)throw new Error('编码努力程度参数应在 0 至 5 之间。');
  const hardwareAcceleration=effort<=1?'prefer-software':effort>=4?'prefer-hardware':'no-preference';
  return {crf,effort,hardwareAcceleration};
}

export async function encodeVideo(file:File,crf:number,effort:number,onProgress:(value:number)=>void,signal:AbortSignal):Promise<File>{
  if(file.size>500*1024*1024)throw new Error('浏览器编码仅处理 500 MB 以内的视频，请对较大视频使用服务器编码。');
  if(!('VideoEncoder' in globalThis)||!('VideoDecoder' in globalThis))throw new Error('当前浏览器不支持 WebCodecs，请使用服务器编码。');

  const profile=browserVp9Profile(crf,effort);
  const media=await bounded(import('mediabunny'),120000,'浏览器编码组件加载超时，请检查连接或使用服务器编码。');
  const {ALL_FORMATS,BlobSource,BufferTarget,Conversion,ConversionCanceledError,Input,Output,Quality,WebMOutputFormat,canEncodeAudio,canEncodeVideo}=media;
  const quality=new Quality({quantizer:profile.crf});
  const preferredSupported=await canEncodeVideo('vp9',{quality,hardwareAcceleration:profile.hardwareAcceleration});
  const fallbackSupported=profile.hardwareAcceleration==='no-preference'
    ? preferredSupported
    : await canEncodeVideo('vp9',{quality,hardwareAcceleration:'no-preference'});
  if(!preferredSupported&&!fallbackSupported)throw new Error('当前浏览器无法使用指定 VP9 质量参数，请使用服务器编码。');
  if(!await canEncodeAudio('opus'))throw new Error('当前浏览器无法编码 Opus 音频，请使用服务器编码。');

  type Acceleration=BrowserVp9Profile['hardwareAcceleration'];
  const runConversion=async(hardwareAcceleration:Acceleration):Promise<ArrayBuffer>=>{
    const input=new Input({formats:ALL_FORMATS,source:new BlobSource(file)});
    const target=new BufferTarget();
    const output=new Output({format:new WebMOutputFormat(),target});
    let conversion:Awaited<ReturnType<typeof Conversion.init>>|null=null;
    let timedOut=false;
    const cancel=()=>{
      if(conversion)void conversion.cancel();
      else input.dispose();
    };
    signal.addEventListener('abort',cancel,{once:true});
    try{
      if(signal.aborted)throw new Error('编码已取消');
      conversion=await Conversion.init({
        input,
        output,
        tracks:'primary',
        copy:false,
        showWarnings:false,
        video:{codec:'vp9',quality,hardwareAcceleration,forceTranscode:true},
        audio:{codec:'opus',forceTranscode:true}
      });
      if(signal.aborted)throw new Error('编码已取消');
      if(!conversion.isValid)throw new Error('当前浏览器无法使用 VP9/Opus 完成转码，请使用服务器编码。');
      conversion.onProgress=(progress)=>{
        onProgress(Math.max(0,Math.min(99,progress*100)));
        if(signal.aborted)void conversion?.cancel();
      };

      let timeout:ReturnType<typeof setTimeout>|undefined;
      try{
        const execute=conversion.execute();
        const timeoutPromise=new Promise<never>((_,reject)=>{
          timeout=setTimeout(()=>{
            timedOut=true;
            void conversion?.cancel();
            reject(new Error('浏览器编码超过两小时，请使用服务器编码。'));
          },7200000);
        });
        await Promise.race([execute,timeoutPromise]);
      }finally{
        if(timeout!==undefined)clearTimeout(timeout);
      }

      if(signal.aborted)throw new Error('编码已取消');
      if(timedOut)throw new Error('浏览器编码超过两小时，请使用服务器编码。');
      if(!target.buffer)throw new Error('浏览器编码没有生成输出文件。');
      return target.buffer;
    }finally{
      signal.removeEventListener('abort',cancel);
      input.dispose();
    }
  };

  onProgress(0);
  const preferredAcceleration=preferredSupported?profile.hardwareAcceleration:'no-preference';
  let buffer:ArrayBuffer;
  try{
    buffer=await runConversion(preferredAcceleration);
  }catch(error){
    if(signal.aborted||error instanceof ConversionCanceledError)throw new Error('编码已取消');
    const message=error instanceof Error?error.message:String(error);
    const unsupported=/Unsupported configuration|NotSupportedError|not supported/i.test(message);
    if(preferredAcceleration!=='no-preference'&&fallbackSupported&&unsupported){
      onProgress(0);
      try{
        buffer=await runConversion('no-preference');
      }catch(fallbackError){
        if(signal.aborted||fallbackError instanceof ConversionCanceledError)throw new Error('编码已取消');
        const fallbackMessage=fallbackError instanceof Error?fallbackError.message:String(fallbackError);
        if(fallbackMessage.startsWith('当前浏览器')||fallbackMessage.startsWith('浏览器编码'))throw fallbackError;
        throw new Error(`浏览器 VP9 编码失败：${fallbackMessage}`);
      }
    }else{
      if(message.startsWith('当前浏览器')||message.startsWith('浏览器编码'))throw error;
      throw new Error(`浏览器 VP9 编码失败：${message}`);
    }
  }

  onProgress(100);
  return new File([buffer],file.name.replace(/\.[^.]+$/,'')+'.webm',{type:'video/webm'});
}
