export type EditorScope={kind:'attempts'|'assessments';id:string;question:string};
type Doc={rev:number;canonical:string|null;seen:boolean;pending:string|null;inflight:string|null;conflict:boolean};
type Sibling={name:string;content:string};
type Resolution={detail?:string;documentation:string};
type ResolutionSnapshot={name:string;doc:Doc;revision:number;text:string;offset:number;context:Sibling[]};
type DiagnosticReply={type:string;rev?:number;data?:unknown};
const FOREGROUND_INTERRUPTED=Symbol('foreground diagnostics interruption');
type DiagnosticJob={id:number;name:string;text:string;context:Sibling[];finish:(reply?:DiagnosticReply,preempted?:boolean)=>void;cancel:(notify?:boolean,preempted?:boolean)=>void};
const sameContext=(a:Sibling[],b:Sibling[])=>a.length===b.length&&a.every((f,i)=>f.name===b[i].name&&f.content===b[i].content);
export type Role='connecting'|'offline'|'reader'|'writer';
const RECONNECT_WINDOW_MS=30_000;
export class EditorSession {
 private debounce=0;
 private siblings:Sibling[]=[];
 private accessEpoch=0;
 private diagnosticsOffered=false;
 private diagnostic?:DiagnosticJob;
 private interactive=0;
 private diagnosticGeneration=0;
 get supportsDiagnostics(){return this.diagnosticsOffered&&!this.stopped&&this.role==='writer'&&this.socket?.readyState===WebSocket.OPEN;}
 private snapshotChanged=new Set<()=>void>();
 private resolved?:{snapshot:ResolutionSnapshot;items:Map<string,Resolution>};
 context(files:Sibling[]){
  if(this.stopped)return;
  const active=this.diagnostic;
  if(active&&!sameContext(active.context,files.filter(f=>f.name!==active.name)))active.cancel();
  this.siblings=files;
 }
 private signalSnapshot(){for(const fn of this.snapshotChanged)fn();}
 private validSnapshot(d:Doc,text:string){return d.seen&&d.canonical===text&&d.inflight===null&&d.pending===null&&!d.conflict;}
 private waitForSnapshot(valid:()=>boolean,stop:()=>boolean,signal?:AbortSignal){
  if(valid()||stop()||signal?.aborted)return Promise.resolve();
  return new Promise<void>(resolve=>{
   const done=()=>{clearTimeout(timer);this.snapshotChanged.delete(changed);signal?.removeEventListener('abort',done);resolve()};
   const changed=()=>{if(valid()||stop()||signal?.aborted)done()};
   const timer=window.setTimeout(done,1500);
   this.snapshotChanged.add(changed);signal?.addEventListener('abort',done,{once:true});
  });
 }
 private matchesResolution(s:ResolutionSnapshot,name:string,doc:Doc,text:string,offset:number,context:Sibling[]){
  return !this.stopped&&this.role==='writer'&&this.socket?.readyState===WebSocket.OPEN&&
   s.name===name&&s.doc===doc&&s.revision===doc.rev&&s.text===text&&s.offset===offset&&
   this.validSnapshot(doc,text)&&sameContext(s.context,context);
 }
 // Same currently acknowledged snapshot in this authenticated session, never across files, revisions or scopes.
 cachedResolution(name:string,text:string,offset:number,token:string){
  const cache=this.resolved,doc=this.docs.get(name);
  if(cache&&doc&&this.matchesResolution(cache.snapshot,name,doc,text,offset,this.siblings.filter(f=>f.name!==name)))
   return cache.items.get(token);
  return undefined;
 }
 private rememberResolution(s:ResolutionSnapshot,token:string,value:unknown){
  if(!value||typeof value!=='object')return;
  const {detail,documentation}=value as Partial<Resolution>;
  if(typeof documentation!=='string'||!documentation.trim()||documentation.length>32768)return;
  if(!this.resolved||!this.matchesResolution(this.resolved.snapshot,s.name,s.doc,s.text,s.offset,s.context))
   this.resolved={snapshot:s,items:new Map()};
  const items=this.resolved.items;
  items.delete(token);items.set(token,{detail:typeof detail==='string'&&detail.length<=4096?detail:undefined,documentation});
  if(items.size>24){const oldest=items.keys().next().value;if(oldest!==undefined)items.delete(oldest)}
 }
 private socket:WebSocket|null=null;private docs=new Map<string,Doc>();private next=0;private stopped=false;
 private waiting=new Map<number,(value:any)=>void>();private reconnect=0;private connectTimeout=0;private retry=0;
 private reconnectDeadline=0;private suspended=false;private blocked=false;
 analysisUnavailable=false;
 role:Role='connecting';
 constructor(private scope:EditorScope,private change:()=>void){
  globalThis.addEventListener?.('online',this.onOnline);
  globalThis.addEventListener?.('pagehide',this.onHide);
  globalThis.addEventListener?.('pageshow',this.onShow);
  this.open();
 }
 private onOnline=()=>{
  if(this.stopped||this.suspended||this.blocked||this.socket)return;
  this.reconnectDeadline=0;this.retry=0;this.open();
 };
 private onHide=(event:PageTransitionEvent)=>{
  if(!event.persisted){this.close();return;}
  this.suspended=true;
  this.disconnect(this.socket,false);
 };
 private onShow=(event:PageTransitionEvent)=>{
  if(!event.persisted||!this.suspended)return;
  this.suspended=false;this.onOnline();
 };
 private releaseSocket(socket:WebSocket|null){
  clearTimeout(this.connectTimeout);this.connectTimeout=0;
  this.socket=null;
  if(socket){
   socket.onopen=null;socket.onmessage=null;socket.onerror=null;socket.onclose=null;
   try{socket.close()}catch{}
  }
 }
 private resetDocuments(){
  for(const d of this.docs.values()){
   if(d.inflight!==null&&d.pending===null)d.pending=d.inflight;
   d.inflight=null;d.seen=false;
  }
 }
 private disconnect(socket:WebSocket|null,retry:boolean){
  if(this.stopped||socket!==this.socket)return;
  this.releaseSocket(socket);
  clearTimeout(this.reconnect);this.reconnect=0;
  clearTimeout(this.debounce);this.debounce=0;
  this.diagnostic?.cancel(false);this.diagnosticsOffered=false;
  this.role='offline';this.accessEpoch++;this.resetDocuments();this.resolved=undefined;
  this.signalSnapshot();this.clear();this.change();
  if(!retry||this.suspended||this.blocked)return;
  if(!this.reconnectDeadline)this.reconnectDeadline=Date.now()+RECONNECT_WINDOW_MS;
  const delay=Math.min(8_000,1_200*2**Math.min(3,this.retry++));
  if(Date.now()+delay<this.reconnectDeadline)this.reconnect=window.setTimeout(()=>this.open(),delay);
 }
 private key(){return 'sc.lsp.'+this.scope.kind+'.'+this.scope.id;}
 private availability(unavailable:boolean){if(this.analysisUnavailable!==unavailable){this.analysisUnavailable=unavailable;this.change()}}
 private send(data:any){if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify(data));}
 private doc(n:string){let d=this.docs.get(n);if(!d){d={rev:0,canonical:null,seen:false,pending:null,inflight:null,conflict:false};this.docs.set(n,d);this.send({op:'read',name:n});}return d;}
 private open(){
  if(this.stopped||this.suspended||this.blocked||this.socket)return;
  clearTimeout(this.reconnect);this.reconnect=0;
  if(!this.reconnectDeadline)this.reconnectDeadline=Date.now()+RECONNECT_WINDOW_MS;
  const remaining=this.reconnectDeadline-Date.now();
  if(remaining<=0)return;
  let socket:WebSocket;
  try{socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/editor-ws/'+this.scope.kind+'/'+encodeURIComponent(this.scope.id)+'/'+encodeURIComponent(this.scope.question));}
  catch{this.disconnect(null,true);return;}
  this.socket=socket;
  this.connectTimeout=window.setTimeout(()=>this.disconnect(socket,true),Math.min(remaining,10_000));
  socket.onopen=()=>{if(this.stopped||socket!==this.socket)return;let resume=null;try{resume=sessionStorage.getItem(this.key())}catch{}this.send({page:pageId,resume});};
  socket.onmessage=e=>{
   if(this.stopped||socket!==this.socket)return;
   let m:any;try{m=JSON.parse(e.data)}catch{return}
   if(m.type==='ready'||m.type==='role'){
    if(m.role!=='writer'&&m.role!=='reader')return;
    clearTimeout(this.connectTimeout);this.connectTimeout=0;this.reconnectDeadline=0;
    this.diagnostic?.cancel();this.clear();this.resetDocuments();
    this.diagnosticsOffered=m.capabilities?.diagnostics===true;
    this.role=m.role;this.retry=0;this.accessEpoch++;this.resolved=undefined;if(m.ticket)try{sessionStorage.setItem(this.key(),m.ticket)}catch{}
    for(const name of this.docs.keys())this.send({op:'read',name});this.signalSnapshot();this.change();return;
   }
   if(m.type==='state'||m.type==='conflict'||m.type==='ack'){
    const d=this.docs.get(m.name);if(!d)return;
    if(m.type==='ack'){d.canonical=d.inflight;d.inflight=null}
    else{d.canonical=m.text;d.inflight=null;if(d.pending!==null&&m.text!==null&&m.text!==d.pending)d.conflict=true;}
    d.seen=true;d.rev=m.rev;this.flush(m.name,d);this.signalSnapshot();this.change();return;
   }
   if(m.type==='result'||m.type==='unavailable'){
    const diagnostics=this.diagnostic;if(diagnostics&&diagnostics.id===m.id){diagnostics.finish(m);return;}
    const finish=this.waiting.get(m.id);if(!finish)return;
    if(m.type==='result'||m.reason==='analysis'||m.reason==='capacity')this.availability(m.type==='unavailable');
    finish(m.type==='result'?m.data:undefined);
   }
  };
  socket.onclose=event=>{
   if(this.stopped||socket!==this.socket)return;
   if(event?.code===1008){
    this.blocked=true;
    try{sessionStorage.removeItem(this.key())}catch{}
   }
   this.disconnect(socket,!this.blocked);
  };
 }
 private clear(){for(const f of this.waiting.values())f(undefined);this.waiting.clear()}
 set(name:string,text:string){if(this.stopped)return;if(this.diagnostic?.name===name&&this.diagnostic.text!==text)this.diagnostic.cancel();const d=this.doc(name);if(!d.conflict)d.pending=text===(d.inflight??d.canonical)?null:text;clearTimeout(this.debounce);this.debounce=window.setTimeout(()=>{for(const [n,doc] of this.docs)this.flush(n,doc)},120)}
 state(name:string){return this.docs.get(name)}
 private flush(name:string,d:Doc){if(!d.seen||d.conflict||this.role!=='writer'||d.pending===null||d.inflight!==null)return;
  if(d.pending===d.canonical){d.pending=null;return}d.inflight=d.pending;d.pending=null;this.send({op:'update',name,base:d.rev,text:d.inflight});}
 take(){this.send({op:'takeover'})}
 choose(name:string,local:boolean){if(this.stopped)return;const d=this.doc(name);d.conflict=false;if(!local)d.pending=null;this.flush(name,d);this.change()}
 async ask(name:string,text:string,offset:number,op='completion',token?:string,signal?:AbortSignal):Promise<any>{
  if(op==='diagnostics')return this.askDiagnostics(name,text,offset,signal);
  if(op!=='completion'&&op!=='resolve'&&op!=='signature'&&op!=='hover')return this.askCurrent(name,text,offset,op,token,signal);
  if(signal?.aborted)return undefined;
  // Navigation/completion/signature/hover never wait behind a background diagnostic.
  this.interactive++;this.diagnostic?.cancel(true,true);
  try{return await this.askCurrent(name,text,offset,op,token,signal)}finally{if(--this.interactive===0)this.signalSnapshot()}
 }
 private waitForDiagnosticIdle(valid:()=>boolean,signal?:AbortSignal){
  if(!this.interactive||!valid())return Promise.resolve();
  return new Promise<void>(resolve=>{
   const done=()=>{this.snapshotChanged.delete(changed);signal?.removeEventListener('abort',done);resolve()};
   const changed=()=>{if(!this.interactive||!valid())done()};
   this.snapshotChanged.add(changed);signal?.addEventListener('abort',done,{once:true});
  });
 }
 private async askDiagnostics(name:string,text:string,offset:number,signal?:AbortSignal):Promise<unknown[]|undefined>{
  const doc=this.docs.get(name),socket=this.socket,epoch=this.accessEpoch;
  if(!doc)return;
  const rev=doc.rev,context=this.siblings.filter(f=>f.name!==name).map(f=>({name:f.name,content:f.content}));
  const eligible=()=>!signal?.aborted&&this.supportsDiagnostics&&this.socket===socket&&this.accessEpoch===epoch&&
   this.docs.get(name)===doc&&doc.rev===rev&&this.validSnapshot(doc,text)&&
   sameContext(context,this.siblings.filter(f=>f.name!==name));
  if(!eligible())return;
  const generation=++this.diagnosticGeneration;
  const valid=()=>generation===this.diagnosticGeneration&&eligible();
  // At most one event-driven resume of this exact snapshot. Never retry a timeout or failed result.
  let resumed=false;
  if(this.interactive){resumed=true;await this.waitForDiagnosticIdle(valid,signal);}
  while(valid()&&!this.interactive){
   const outcome=await this.sendDiagnostic(name,text,offset,rev,context,valid,signal);
   if(outcome!==FOREGROUND_INTERRUPTED)return outcome;
   if(resumed)return;
   resumed=true;await this.waitForDiagnosticIdle(valid,signal);
  }
 }
 private sendDiagnostic(name:string,text:string,offset:number,rev:number,context:Sibling[],valid:()=>boolean,signal?:AbortSignal){
  const id=++this.next,socket=this.socket;
  this.diagnostic?.cancel();
  return new Promise<unknown[]|undefined|typeof FOREGROUND_INTERRUPTED>(resolve=>{
   const finish=(reply?:DiagnosticReply,preempted=false)=>{
    if(this.diagnostic?.id!==id)return;
    this.diagnostic=undefined;window.clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
    const exact=reply?.type==='result'&&reply.rev===rev&&Array.isArray(reply.data)&&valid();
    resolve(preempted?FOREGROUND_INTERRUPTED:exact?reply.data as unknown[]:undefined);
   };
   const cancel=(notify=true,preempted=false)=>{if(notify&&this.socket===socket)this.send({op:'cancel',id});finish(undefined,preempted)};
   const onAbort=()=>cancel();
   // Pyright cold analysis can use 16 s; allow 2 s for gateway/transport without retrying.
   const timer=window.setTimeout(onAbort,18_000);
   this.diagnostic={id,name,text,context,finish,cancel};
   signal?.addEventListener('abort',onAbort,{once:true});
   // Advisory, read-only: diagnostics must never publish input or issue a snapshot read.
   this.send({id,op:'diagnostics',name,offset,rev,context});
  });
 }
 private async askCurrent(name:string,text:string,offset:number,op:string,token?:string,signal?:AbortSignal):Promise<any>{
  if(this.role==='connecting')await this.waitForSnapshot(()=>this.role!=='connecting',()=>this.stopped,signal);
  if(this.role!=='writer'||this.stopped||signal?.aborted)return undefined;
  const d=this.doc(name);
  if(op!=='resolve'){this.set(name,text);this.flush(name,d)}
  // Resolving an old suggestion may read that acknowledged snapshot, never publish it.
  const valid=()=>this.validSnapshot(d,text);
  if(op!=='resolve'&&!valid())await this.waitForSnapshot(valid,()=>d.conflict||this.stopped||this.role!=='writer',signal);
  if(!valid()||this.stopped||signal?.aborted||this.role!=='writer'||this.socket?.readyState!==WebSocket.OPEN)return undefined;
  const context=this.siblings.filter(f=>f.name!==name).map(f=>({name:f.name,content:f.content})),socket=this.socket,accessEpoch=this.accessEpoch;
  const snapshot=op==='resolve'&&token?{name,doc:d,revision:d.rev,text,offset,context}:undefined;
  if(snapshot&&token){
   const hit=this.cachedResolution(name,text,offset,token);if(hit)return hit;
  }
  const id=++this.next;return new Promise(resolve=>{
   const done=(v:any)=>{
    clearTimeout(timer);signal?.removeEventListener('abort',abort);this.waiting.delete(id);
    if(snapshot&&token){
     if(signal?.aborted||this.socket!==socket||this.accessEpoch!==accessEpoch||!this.matchesResolution(snapshot,name,d,text,offset,this.siblings.filter(f=>f.name!==name))){resolve(undefined);return}
     this.rememberResolution(snapshot,token,v);
    }
    resolve(v);
   };
   const abort=()=>{this.send({op:'cancel',id});done(undefined)};const timer=window.setTimeout(()=>{this.availability(true);abort()},14000);signal?.addEventListener('abort',abort,{once:true});this.waiting.set(id,done);
   this.send({id,op,name,offset,rev:d.rev,token,context});
  });
 }
 close(){
  if(this.stopped)return;
  this.stopped=true;this.role='offline';this.accessEpoch++;
  globalThis.removeEventListener?.('online',this.onOnline);
  globalThis.removeEventListener?.('pagehide',this.onHide);
  globalThis.removeEventListener?.('pageshow',this.onShow);
  this.releaseSocket(this.socket);
  clearTimeout(this.debounce);clearTimeout(this.reconnect);this.debounce=0;this.reconnect=0;
  this.diagnostic?.cancel(false);this.diagnosticsOffered=false;this.resolved=undefined;
  this.signalSnapshot();this.snapshotChanged.clear();this.clear();this.docs.clear();this.siblings=[];
 }
}
const pageId=globalThis.crypto?.randomUUID?.()??'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>((Math.random()*16|0)&(c==='x'?15:3)|(c==='y'?8:0)).toString(16));
