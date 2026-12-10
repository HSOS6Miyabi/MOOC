async function bounded<T>(work:Promise<T>,milliseconds:number,message:string):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),milliseconds);})]);}
  finally{if(timer!==undefined)clearTimeout(timer);}
}

export function vp9Arguments(crf:number,effort:number,hardwareConcurrency:number):string[]{
  if(!Number.isInteger(crf)||crf<0||crf>63||!Number.isInteger(effort)||effort<0||effort>5)throw new Error('CRF 应在 0 至 63 之间，编码努力程度参数应在 0 至 5 之间。');
  const concurrency=Number.isFinite(hardwareConcurrency)?Math.floor(hardwareConcurrency):2;
  const threads=Math.min(2,Math.max(1,concurrency||2));
  return [
    '-filter_threads','1','-filter_complex_threads','1',
    '-i','input',
    '-map','0:v:0','-map','0:a?',
    '-c:v','libvpx-vp9','-b:v','0','-crf',String(crf),
    '-cpu-used',String(effort),'-row-mt','1','-threads',String(threads),
    '-c:a','libvorbis','output.webm'
  ];
}

export function hevcPlaybackArguments(hardwareConcurrency:number):string[]{
 const args=vp9Arguments(24,5,hardwareConcurrency);
 args.splice(args.indexOf('-i'),0,'-c:v','hevc','-threads','2');
 args[args.indexOf('-cpu-used')+1]='8';
 args.splice(args.indexOf('-c:a'),0,'-deadline','realtime');
 return args;
}

export async function encodeVideo(file:File,crf:number,effort:number,onProgress:(value:number)=>void,signal:AbortSignal,onLog?:(message:string)=>void,sampleSeconds?:number,purpose?:'hevc-playback'):Promise<File>{
  if(!globalThis.crossOriginIsolated||typeof SharedArrayBuffer==='undefined')throw new Error('当前浏览器环境无法使用多线程编码，请使用服务器编码。');
  if(file.size>500*1024*1024)throw new Error('浏览器编码仅处理 500 MB 以内的视频，请对较大视频使用服务器编码。');
  const args=purpose==='hevc-playback'?hevcPlaybackArguments(navigator.hardwareConcurrency||2):vp9Arguments(crf,effort,navigator.hardwareConcurrency||2);
  if(sampleSeconds!==undefined){
    if(!Number.isFinite(sampleSeconds)||sampleSeconds<1||sampleSeconds>60)throw new Error('试编码时长应在 1 至 60 秒之间。');
    args.splice(args.length-1,0,'-t',String(sampleSeconds));
  }
  const {FFmpeg}=await import('@ffmpeg/ffmpeg');
  const ffmpeg=new FFmpeg();
  const cancel=()=>ffmpeg.terminate();
  signal.addEventListener('abort',cancel,{once:true});
  try{
    if(signal.aborted)throw new Error('编码已取消');
    onProgress(0);
    await bounded(ffmpeg.load({coreURL:'/media-runtime/ffmpeg-core.js',wasmURL:'/media-runtime/ffmpeg-core.wasm'}),120000,'浏览器编码器加载超时，请检查连接或选择服务器编码。');
    if(signal.aborted)throw new Error('编码已取消');
    ffmpeg.on('progress',({progress})=>onProgress(Math.max(0,Math.min(99,progress*100))));
    if(onLog)ffmpeg.on('log',({message})=>onLog(message));
    const name='input.'+(file.name.split('.').pop()?.replace(/[^a-zA-Z0-9]/g,'')||'mp4');
    await ffmpeg.writeFile(name,new Uint8Array(await file.arrayBuffer()));
    const command=args.map(value=>value==='input'?name:value);
    const code=await bounded(ffmpeg.exec(command),7200000,'浏览器编码超过两小时，请使用服务器编码。');
    if(code!==0)throw new Error('浏览器编码失败，可改用服务器编码。');
    const data=await ffmpeg.readFile('output.webm');
    if(typeof data==='string')throw new Error('编码结果无效');
    onProgress(100);
    return new File([data.slice().buffer as ArrayBuffer],file.name.replace(/\.[^.]+$/,'')+'.webm',{type:'video/webm'});
  }catch(error){
    if(signal.aborted)throw new Error('编码已取消');
    if(error instanceof Error&&!error.message.includes('memory access out of bounds'))throw error;
    throw new Error('浏览器编码未能完成，请选择服务器编码。');
  }finally{
    signal.removeEventListener('abort',cancel);
    try{ffmpeg.terminate();}catch{}
  }
}
