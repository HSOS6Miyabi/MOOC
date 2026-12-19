export type EditorScope={kind:'attempts'|'assessments';id:string;question:string};
type Doc={rev:number;canonical:string|null;seen:boolean;pending:string|null;inflight:string|null;conflict:boolean};
export type Role='connecting'|'offline'|'reader'|'writer';
export class EditorSession {
 private debounce=0;
 private siblings:{name:string;content:string}[]=[];
 context(files:{name:string;content:string}[]){this.siblings=files;}
 private socket:WebSocket|null=null;private docs=new Map<string,Doc>();private next=0;private stopped=false;
 private waiting=new Map<number,(value:any)=>void>();private reconnect=0;private retry=0;
 analysisUnavailable=false;
 role:Role='connecting';constructor(private scope:EditorScope,private change:()=>void){this.open()}
 private key(){return 'sc.lsp.'+this.scope.kind+'.'+this.scope.id;}
 private availability(unavailable:boolean){if(this.analysisUnavailable!==unavailable){this.analysisUnavailable=unavailable;this.change()}}
 private send(data:any){if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify(data));}
 private doc(n:string){let d=this.docs.get(n);if(!d){d={rev:0,canonical:null,seen:false,pending:null,inflight:null,conflict:false};this.docs.set(n,d);this.send({op:'read',name:n});}return d;}
 private open(){
  if(this.stopped)return;
  let socket:WebSocket;
  try{socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/editor-ws/'+this.scope.kind+'/'+encodeURIComponent(this.scope.id)+'/'+encodeURIComponent(this.scope.question));}
  catch{this.role='offline';this.change();return;}
  this.socket=socket;
  socket.onopen=()=>{if(this.stopped)return;let resume=null;try{resume=sessionStorage.getItem(this.key())}catch{}this.send({page:pageId,resume});};
  socket.onmessage=e=>{
   if(this.stopped||socket!==this.socket)return;
   let m:any;try{m=JSON.parse(e.data)}catch{return}
   if(m.type==='ready'||m.type==='role'){
    this.role=m.role;this.retry=0;if(m.ticket)try{sessionStorage.setItem(this.key(),m.ticket)}catch{}
    for(const [name,d] of this.docs){d.seen=false;this.send({op:'read',name})}this.change();return;
   }
   if(m.type==='state'||m.type==='conflict'||m.type==='ack'){
    const d=this.docs.get(m.name);if(!d)return;
    if(m.type==='ack'){d.canonical=d.inflight;d.inflight=null}
    else{d.canonical=m.text;d.inflight=null;if(d.pending!==null&&m.text!==null&&m.text!==d.pending)d.conflict=true;}
    d.seen=true;d.rev=m.rev;this.flush(m.name,d);this.change();return;
   }
   if(m.type==='result'||m.type==='unavailable'){
    const finish=this.waiting.get(m.id);if(!finish)return;
    if(m.type==='result'||m.reason==='analysis'||m.reason==='capacity')this.availability(m.type==='unavailable');
    finish(m.type==='result'?m.data:undefined);
   }
  };
  socket.onclose=()=>{
   if(this.stopped||socket!==this.socket)return;
   this.role='offline';for(const d of this.docs.values()){if(d.inflight!==null&&d.pending===null)d.pending=d.inflight;d.inflight=null;d.seen=false}
   this.clear();this.change();this.reconnect=window.setTimeout(()=>this.open(),Math.min(30000,1200*2**Math.min(5,this.retry++)));
  };
 }
 private clear(){for(const f of this.waiting.values())f(undefined);this.waiting.clear()}
 set(name:string,text:string){const d=this.doc(name);if(!d.conflict)d.pending=text===(d.inflight??d.canonical)?null:text;clearTimeout(this.debounce);this.debounce=window.setTimeout(()=>{for(const [n,doc] of this.docs)this.flush(n,doc)},120)}
 state(name:string){return this.docs.get(name)}
 private flush(name:string,d:Doc){if(!d.seen||d.conflict||this.role!=='writer'||d.pending===null||d.inflight!==null)return;
  if(d.pending===d.canonical){d.pending=null;return}d.inflight=d.pending;d.pending=null;this.send({op:'update',name,base:d.rev,text:d.inflight});}
 take(){this.send({op:'takeover'})}
 choose(name:string,local:boolean){const d=this.doc(name);d.conflict=false;if(!local)d.pending=null;this.flush(name,d);this.change()}
 async ask(name:string,text:string,offset:number,op='completion',token?:string,signal?:AbortSignal):Promise<any>{
  const sleep=()=>new Promise(r=>setTimeout(r,25));
  for(let i=0;i<60&&this.role==='connecting'&&!this.stopped&&!signal?.aborted;i++)await sleep();
  if(this.role!=='writer'||this.stopped||signal?.aborted)return undefined;
  const d=this.doc(name);
  if(op!=='resolve'){this.set(name,text);this.flush(name,d)}
  // Resolving an old suggestion may read that acknowledged snapshot, never publish it.
  const valid=()=>d.seen&&d.canonical===text&&d.inflight===null&&d.pending===null&&!d.conflict;
  if(op!=='resolve')for(let i=0;i<60&&!valid()&&!d.conflict&&!this.stopped&&!signal?.aborted;i++)await sleep();
  if(!valid()||this.stopped||signal?.aborted||this.role!=='writer')return undefined;
  const id=++this.next;return new Promise(resolve=>{
   const done=(v:any)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);this.waiting.delete(id);resolve(v)};
   const abort=()=>{this.send({op:'cancel',id});done(undefined)};const timer=window.setTimeout(()=>{this.availability(true);abort()},14000);signal?.addEventListener('abort',abort,{once:true});this.waiting.set(id,done);
   this.send({id,op,name,offset,rev:d.rev,token,context:this.siblings.filter(f=>f.name!==name)});
  });
 }
 close(){this.stopped=true;clearTimeout(this.debounce);clearTimeout(this.reconnect);this.clear();this.socket?.close()}
}
const pageId=globalThis.crypto?.randomUUID?.()??'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>((Math.random()*16|0)&(c==='x'?15:3)|(c==='y'?8:0)).toString(16));
