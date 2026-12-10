import {LatestRequest} from './latestRequest.ts';

export class ReportQuery {
 private readonly requests=new LatestRequest();
 cancel(){this.requests.cancel();}
 async load<T>(read:(signal:AbortSignal)=>Promise<T>,apply:(value:T)=>void,fail:(message:string)=>void,loading:(value:boolean)=>void){
  const token=this.requests.begin();
  loading(true);fail('');
  try{
   const value=await read(token.signal);
   if(this.requests.isCurrent(token))apply(value);
  }catch(error){
   if(this.requests.isCurrent(token))fail(error instanceof Error?error.message:String(error));
  }finally{
   if(this.requests.isCurrent(token))loading(false);
  }
 }
}
