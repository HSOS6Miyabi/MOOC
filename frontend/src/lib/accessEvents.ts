export type SiteChange='notifications'|'admin_alerts'|'branding'|'features'|'admin_scheduler'|'encoders'|'admin_knowledge';

/** Subscribe to authenticated access changes without polling /me. */
export function subscribeAccessEvents(onAccess:(data:string,reconnected:boolean)=>void,onSessionEnd:()=>void,onDisconnected?:()=>void,onSite?:(topic:SiteChange)=>void,onInterrupted?:()=>void) {
  if(typeof EventSource==='undefined')return ()=>{};
  const delays=[350,1000,2500,5000,8000];
  const stableMs=30000;
  let source:EventSource|undefined,retry:number|undefined,handshake:number|undefined;
  let failures=0,stopped=false,suspended=false,notifiedDisconnected=false,seenSnapshot=false,interruptionChecked=false;
  const drop=()=>{
    window.clearTimeout(retry);retry=undefined;
    window.clearTimeout(handshake);handshake=undefined;
    source?.close();source=undefined;
  };
  const stop=()=>{
    if(stopped)return;
    stopped=true;drop();
    window.removeEventListener('online',online);
    window.removeEventListener('offline',offline);
    window.removeEventListener('pagehide',hide);
    window.removeEventListener('pageshow',show);
    document.removeEventListener('visibilitychange',visible);
  };
  const notifyDisconnected=()=>{
    if(!notifiedDisconnected){notifiedDisconnected=true;onDisconnected?.();}
  };
  const reconnect=(stable=false)=>{
    notifyDisconnected();
    drop();
    if(stable)failures=0;
    if(stopped||suspended||navigator.onLine===false||failures>=delays.length)return;
    retry=window.setTimeout(connect,delays[failures++]);
  };
  function connect(){
    retry=undefined;
    if(stopped||source||suspended||navigator.onLine===false)return;
    let current:EventSource;
    try{current=new EventSource('/api/v1/access-events?permissions=true&site=true');}
    catch{reconnect();return;}
    source=current;
    let first=true,readyAt:number|undefined;
    handshake=window.setTimeout(()=>{if(source===current)reconnect();},12000);
    const apply=(event:Event)=>{
      if(source!==current||stopped)return;
      window.clearTimeout(handshake);handshake=undefined;
      if(readyAt===undefined)readyAt=Date.now();
      notifiedDisconnected=false;interruptionChecked=false;
      const reconnected=first&&seenSnapshot;first=false;seenSnapshot=true;
      onAccess((event as MessageEvent<string>).data,reconnected);
    };
    current.addEventListener('access',apply);
    current.addEventListener('permissions',apply);
    current.addEventListener('site',event=>{
      if(source!==current||stopped)return;
      try{
        const topic=JSON.parse((event as MessageEvent<string>).data)?.topic;
        if(topic==='notifications'||topic==='admin_alerts'||topic==='branding'||topic==='features'||topic==='admin_scheduler'||topic==='encoders'||topic==='admin_knowledge')onSite?.(topic);
      }catch{}
    });
    current.addEventListener('session',()=>{
      if(source!==current||stopped)return;
      notifyDisconnected();stop();onSessionEnd();
    });
    current.addEventListener('error',()=>{
      if(source!==current||stopped)return;
      // A healthy reconnect already supplies a snapshot. If a replacement for
      // an established stream fails before its snapshot, EventSource cannot tell
      // us why. Recheck with /me at most once per outage, never on every retry.
      const needsValidation=seenSnapshot&&first&&!interruptionChecked&&navigator.onLine!==false;
      if(needsValidation)interruptionChecked=true;
      reconnect(readyAt!==undefined&&Date.now()-readyAt>=stableMs);
      if(needsValidation)onInterrupted?.();
    });
  }
  function online(){if(stopped||suspended||source)return;drop();failures=0;connect();}
  function offline(){drop();notifyDisconnected();}
  function hide(event:PageTransitionEvent){
    if(event.persisted){suspended=true;drop();}
    else stop();
  }
  function show(event:PageTransitionEvent){if(event.persisted&&!stopped){suspended=false;online();}}
  function visible(){if(document.visibilityState==='visible'&&!source&&retry===undefined)online();}
  window.addEventListener('online',online);
  window.addEventListener('offline',offline);
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',show);
  document.addEventListener('visibilitychange',visible);
  connect();
  return stop;
}
