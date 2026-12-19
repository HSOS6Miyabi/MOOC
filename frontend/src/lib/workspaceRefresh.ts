type RefreshEvents = {
 onRefresh:()=>void;
 onSessionEnd:()=>void;
 onUnavailable?:()=>void;
 onReady?:()=>void;
};

const reconnectDelays=[350,1000,2500,5000,8000];
const subscriptionTimeoutMs=12000;
const stableConnectionMs=30000;

/** A scoped invalidation subscription. Reconnect timers never fetch a snapshot. */
export function subscribeWorkspaceRefresh(endpoint:string,events:RefreshEvents):()=>void{
 if(typeof EventSource==='undefined'){events.onUnavailable?.();return ()=>{};}
 let source:EventSource|undefined,retry:ReturnType<typeof setTimeout>|undefined;
 let handshake:ReturnType<typeof setTimeout>|undefined;
 let stopped=false,suspended=false,attempted=false,failures=0;
 function disconnect(){
  clearTimeout(retry);retry=undefined;
  clearTimeout(handshake);handshake=undefined;
  const current=source;source=undefined;current?.close();
 }
 function stop(){
  if(stopped)return;
  stopped=true;disconnect();
  if(typeof window!=='undefined'){
   window.removeEventListener('online',online);
   window.removeEventListener('offline',offline);
   window.removeEventListener('pagehide',hide);
   window.removeEventListener('pageshow',show);
  }
 }
 function connectedToNetwork(){return typeof navigator==='undefined'||navigator.onLine!==false;}
 function reconnect(stable=false){
  disconnect();
  if(stopped||suspended)return;
  if(stable)failures=0;
  if(!connectedToNetwork()||failures>=reconnectDelays.length){events.onUnavailable?.();return;}
  retry=setTimeout(connect,reconnectDelays[failures++]);
 }
 function connect(){
  retry=undefined;
  if(stopped||suspended||source)return;
  if(!connectedToNetwork()){events.onUnavailable?.();return;}
  const recovery=attempted;
  attempted=true;
  let current:EventSource;
  try{current=new EventSource('/api/v1'+endpoint);}catch{reconnect();return;}
  source=current;
  let readyAt:number|undefined;
  const isCurrent=()=>!stopped&&source===current;
  handshake=setTimeout(()=>{if(isCurrent())reconnect();},subscriptionTimeoutMs);
  current.addEventListener('ready',()=>{
   if(!isCurrent()||readyAt!==undefined)return;
   readyAt=Date.now();
   clearTimeout(handshake);handshake=undefined;
   events.onReady?.();
   if(recovery)events.onRefresh();
  });
  current.addEventListener('refresh',()=>{if(isCurrent())events.onRefresh();});
  current.addEventListener('session',()=>{
   if(!isCurrent())return;
   stop();events.onSessionEnd();
  });
  current.addEventListener('error',()=>{
   if(isCurrent())reconnect(readyAt!==undefined&&Date.now()-readyAt>=stableConnectionMs);
  });
 }
 function online(){if(stopped||source||suspended)return;disconnect();failures=0;connect();}
 function offline(){disconnect();if(!stopped&&!suspended)events.onUnavailable?.();}
 function hide(e:PageTransitionEvent){if(e.persisted){suspended=true;disconnect();}else stop();}
 function show(e:PageTransitionEvent){if(e.persisted&&!stopped){suspended=false;online();}}
 if(typeof window!=='undefined'){
  window.addEventListener('online',online);
  window.addEventListener('offline',offline);
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',show);
 }
 connect();
 return stop;
}

/** Collapse invalidations during a read or a protected mutation into one follow-up. */
export function coalesceWorkspaceRefresh(load:()=>Promise<void>,blocked:()=>boolean=()=>false){
 let pending=false,active=false,scheduled=false,stopped=false;
 function flush(){
  if(stopped||active||scheduled||!pending||blocked())return;
  scheduled=true;
  queueMicrotask(()=>{
   scheduled=false;
   if(stopped||active||!pending||blocked())return;
   pending=false;active=true;
   void load().finally(()=>{active=false;flush();});
  });
 }
 return {request(){if(!stopped){pending=true;flush();}},flush,
  stop(){stopped=true;pending=false;}};
}
