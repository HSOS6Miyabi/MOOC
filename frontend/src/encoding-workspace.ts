import {encodeVideo} from './lib/browserEncoding';

let started=false;
const status=document.getElementById('encoding-state');
window.addEventListener('message',event=>{
  if(window.parent===window||event.source!==window.parent||event.origin!==location.origin||
      event.data?.type!=='smartcourse-encoding-start'||!event.ports[0])return;
  const port=event.ports[0];
  if(started){
    port.postMessage({type:'error',message:'编码工作页已在处理任务。'});
    port.close();
    return;
  }
  started=true;
  const {file,crf,effort,sampleSeconds,purpose}=event.data;
  if(!(file instanceof File)){
    port.postMessage({type:'error',message:'视频文件无效'});
    port.close();
    return;
  }
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  port.onmessage=message=>{
    if(message.data?.type==='cancel')cancel();
  };
  window.addEventListener('pagehide',cancel,{once:true});
  port.postMessage({type:'ready'});
  if(status)status.textContent='正在编码视频…';
  void encodeVideo(file,crf,effort,
    value=>port.postMessage({type:'progress',value}),controller.signal,
    message=>port.postMessage({type:'log',message}),sampleSeconds,purpose==='hevc-playback'?'hevc-playback':undefined
  ).then(output=>{
    if(status)status.textContent='编码完成。';
    port.postMessage({type:'complete',file:output});
  }).catch(error=>{
    const message=error instanceof Error?error.message:'浏览器编码失败';
    if(status)status.textContent=message;
    port.postMessage({type:'error',message});
  }).finally(()=>{
    window.removeEventListener('pagehide',cancel);
    port.close();
  });
});

// Apply the current site identity in the standalone encoding document.
void fetch('/api/v1/auth/branding').then(response=>response.ok?response.json():null).then(branding=>{if(branding?.browser_title)document.title=branding.browser_title+' · 浏览器编码工作页';}).catch(()=>{});
