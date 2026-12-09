export class AttendanceReadTimeout extends Error {
 constructor(){super('读取考勤超时，请重试。');this.name='AttendanceReadTimeout';}
}

export async function withAttendanceReadTimeout<T>(signal:AbortSignal,read:(signal:AbortSignal)=>Promise<T>,timeoutMs=30000):Promise<T>{
 signal.throwIfAborted();
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 let cancel=()=>{};
 try{
  const interrupted=new Promise<never>((_,reject)=>{
   cancel=()=>{reject(signal.reason);controller.abort();};
   signal.addEventListener('abort',cancel,{once:true});
   timer=setTimeout(()=>{reject(new AttendanceReadTimeout());controller.abort();},timeoutMs);
  });
  return await Promise.race([interrupted,Promise.resolve().then(()=>{controller.signal.throwIfAborted();return read(controller.signal);})]);
 }finally{
  clearTimeout(timer);
  signal.removeEventListener('abort',cancel);
 }
}
