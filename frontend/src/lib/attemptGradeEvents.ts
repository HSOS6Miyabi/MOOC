/** Follow visible grading changes without polling either status or answers. */
export function subscribeAttemptGradeEvents(
 id:string,onUpdate:()=>void,onRevoked:()=>void,onUnavailable:()=>void,onReady:()=>void=()=>{},
){
 if(typeof EventSource==='undefined'){onUnavailable();return {stop:()=>{},reconnect:()=>false};}
 const delays=[350,1000,2500],stableMs=30000;
 let source:EventSource|undefined,retry:number|undefined,handshake:number|undefined;
 let retries=0,stopped=false,suspended=false,unavailable=false;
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
 const notifyUnavailable=()=>{if(!unavailable){unavailable=true;onUnavailable();}};
 const retryOnce=(stable=false)=>{
  close();
  if(stable)retries=0;
  if(stopped||suspended)return;
  if(navigator.onLine===false||retries>=delays.length){notifyUnavailable();return;}
  retry=window.setTimeout(connect,delays[retries++]);
 };
 function connect(){
  retry=undefined;
  if(stopped||suspended||source||navigator.onLine===false)return;
  let current:EventSource;
  try{current=new EventSource('/api/v1/attempts/'+encodeURIComponent(id)+'/updates');}
  catch{retryOnce();return;}
  source=current;
  let readyAt:number|undefined;
  handshake=window.setTimeout(()=>{if(source===current)retryOnce();},12000);
  current.addEventListener('attempt',()=>{
   if(source!==current||stopped)return;
   window.clearTimeout(handshake);handshake=undefined;
   if(readyAt===undefined){readyAt=Date.now();unavailable=false;onReady();}
   onUpdate();
  });
  current.addEventListener('end',()=>{if(source===current)stop();});
  current.addEventListener('revoked',()=>{if(source===current){stop();onRevoked();}});
  current.addEventListener('error',()=>{
   if(source===current&&!stopped)retryOnce(readyAt!==undefined&&Date.now()-readyAt>=stableMs);
  });
 }
 function reconnect(){
  if(stopped||suspended||source||navigator.onLine===false)return false;
  close();retries=0;connect();return true;
 }
 function online(){if(retry===undefined)reconnect();}
 function offline(){close();if(!stopped&&!suspended)notifyUnavailable();}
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
 return {stop,reconnect};
}
