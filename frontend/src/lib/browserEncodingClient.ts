/**
 * Run browser encoding in a dedicated same-origin document. Removing the
 * document releases its workers and WebAssembly memory.
 */
export async function encodeVideoInWorkspace(
  file:File,crf:number,effort:number,onProgress:(value:number)=>void,
  signal:AbortSignal,onLog?:(message:string)=>void,sampleSeconds?:number,purpose?:'hevc-playback'
):Promise<File>{
  if(signal.aborted)throw new Error('编码已取消');
  if(!globalThis.crossOriginIsolated||typeof SharedArrayBuffer==='undefined'){
    throw new Error('当前浏览器环境无法使用多线程编码，请使用服务器编码。');
  }
  return new Promise<File>((resolve,reject)=>{
    const frame=document.createElement('iframe');
    frame.src='/encoding.html';
    frame.title='浏览器编码工作页';
    frame.hidden=true;
    frame.allow='cross-origin-isolated';
    frame.dataset.smartcourseEncoding='true';
    const channel=new MessageChannel();
    let finished=false;
    const loadTimer=setTimeout(()=>finish(new Error('编码工作页加载超时，请重试或选择服务器编码。')),30000);
    const workTimer=setTimeout(()=>finish(new Error('浏览器编码超过时限，请使用服务器编码。')),7350000);
    function finish(error?:Error,output?:File){
      if(finished)return;
      finished=true;
      clearTimeout(loadTimer);
      clearTimeout(workTimer);
      signal.removeEventListener('abort',cancel);
      channel.port1.close();
      frame.remove();
      if(error)reject(error);
      else if(output)resolve(output);
      else reject(new Error('浏览器编码未返回有效文件。'));
    }
    function cancel(){
      try{channel.port1.postMessage({type:'cancel'});}catch{}
      finish(new Error('编码已取消'));
    }
    channel.port1.onmessage=({data})=>{
      if(finished||!data||typeof data.type!=='string')return;
      switch(data.type){
        case 'ready':
          clearTimeout(loadTimer);
          break;
        case 'progress':
          if(typeof data.value==='number'&&Number.isFinite(data.value)){
            onProgress(Math.max(0,Math.min(100,data.value)));
          }
          break;
        case 'log':
          if(typeof data.message==='string')onLog?.(data.message);
          break;
        case 'complete':
          if(data.file instanceof File)finish(undefined,data.file);
          else finish(new Error('编码结果无效'));
          break;
        case 'error':
          finish(new Error(typeof data.message==='string'?data.message:'浏览器编码失败'));
          break;
      }
    };
    channel.port1.onmessageerror=()=>finish(new Error('编码工作页通信失败，请使用服务器编码。'));
    frame.addEventListener('load',()=>{
      if(finished)return;
      try{
        if(!frame.contentWindow)throw new Error('编码工作页不可用');
        frame.contentWindow.postMessage({
          type:'smartcourse-encoding-start',file,crf,effort,sampleSeconds,purpose
        },location.origin,[channel.port2]);
      }catch(error){
        finish(error instanceof Error?error:new Error('无法启动编码工作页'));
      }
    },{once:true});
    frame.addEventListener('error',()=>finish(new Error('编码工作页加载失败，请使用服务器编码。')),{once:true});
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted){cancel();return;}
    document.body.append(frame);
  });
}
