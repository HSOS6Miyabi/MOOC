export function watchDraftAsset<T extends {id:string;state:string}>(
 id:string,load:(id:string,signal:AbortSignal)=>Promise<T>,
 onValue:(value:T)=>void,onError:(error:unknown)=>void
):()=>void{
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 async function read(){
  if(controller.signal.aborted)return;
  try{
   const value=await load(id,controller.signal);
   if(controller.signal.aborted)return;
   if(value.id!==id)throw new Error('返回的文件编号与当前文件不一致。');
   onValue(value);
   if(value.state==='processing'&&!controller.signal.aborted)timer=setTimeout(()=>void read(),2000);
  }catch(error){if(!controller.signal.aborted)onError(error);}
 }
 void read();
 return ()=>{controller.abort();clearTimeout(timer);};
}
