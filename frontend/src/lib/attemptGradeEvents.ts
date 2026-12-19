/** Follow visible grading changes without polling either status or answers. */
export function subscribeAttemptGradeEvents(
 id:string,onUpdate:()=>void,onRevoked:()=>void,onUnavailable:()=>void,
){
 if(typeof EventSource==='undefined'){onUnavailable();return ()=>{};}
 const delays=[350,1000,2500];
 let source:EventSource|undefined,retry:number|undefined,handshake:number|undefined;
 let retries=0,stopped=false,suspended=false;
 const close=()=>{
  window.clearTimeout(retry);retry=undefined;
  window.clearTimeout(handshake);handshake=undefined;
  const current=source;source=undefined;current?.close();
 };
 const stop=()=>{
  if(stopped)return;
  stopped=true;close();
  window.removeEventListener('online',online);
  window.removeEventListener('offline',offline);
  window.removeEventListener('pagehide',hide);
  window.removeEventListener('pageshow',show);
 };
 const retryOnce=()=>{
  close();
  if(stopped||suspended||navigator.onLine===false)return;
  if(retries>=delays.length){stop();onUnavailable();return;}
  retry=window.setTimeout(connect,delays[retries++]);
 };
 function connect(){
  retry=undefined;
  if(stopped||suspended||source||navigator.onLine===false)return;
  let current:EventSource;
  try{current=new EventSource('/api/v1/attempts/'+encodeURIComponent(id)+'/updates');}
  catch{retryOnce();return;}
  source=current;
  handshake=window.setTimeout(()=>{if(source===current)retryOnce();},12000);
  current.addEventListener('attempt',()=>{
   if(source!==current||stopped)return;
   window.clearTimeout(handshake);handshake=undefined;
   onUpdate();
  });
  current.addEventListener('end',()=>{if(source===current)stop();});
  current.addEventListener('revoked',()=>{if(source===current){stop();onRevoked();}});
  current.addEventListener('error',()=>{if(source===current&&!stopped)retryOnce();});
 }
 function online(){if(!stopped&&!suspended&&!source&&retry===undefined)connect();}
 function offline(){close();}
 function hide(event:PageTransitionEvent){
  if(event.persisted){suspended=true;close();}
  else stop();
 }
 function show(event:PageTransitionEvent){if(event.persisted&&!stopped){suspended=false;online();}}
 window.addEventListener('online',online);
 window.addEventListener('offline',offline);
 window.addEventListener('pagehide',hide);
 window.addEventListener('pageshow',show);
 connect();
 return stop;
}
