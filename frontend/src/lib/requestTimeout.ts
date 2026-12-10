export async function withRequestTimeout<T>(
 read:(signal:AbortSignal)=>Promise<T>,
 options:{signal?:AbortSignal;timeoutMs?:number;message?:string}={}
):Promise<T>{
 const {signal,timeoutMs=15000,message='请求超时，请重试。'}=options;
 signal?.throwIfAborted();
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 let cancel=()=>{};
 try{
  const interrupted=new Promise<never>((_,reject)=>{
   cancel=()=>{reject(signal?.reason);controller.abort(signal?.reason);};
   signal?.addEventListener('abort',cancel,{once:true});
   timer=setTimeout(()=>{const error=new Error(message);reject(error);controller.abort(error);},timeoutMs);
  });
  return await Promise.race([interrupted,Promise.resolve().then(()=>{controller.signal.throwIfAborted();return read(controller.signal);})]);
 }finally{
  clearTimeout(timer);
  signal?.removeEventListener('abort',cancel);
 }
}
