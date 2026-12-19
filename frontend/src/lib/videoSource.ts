export async function readyVideoSource<T extends {state:string}>(
 cache:{current:T|null},uploadSource:()=>Promise<T>,checkExisting:(asset:T)=>Promise<T|null>,
 waitReady:(asset:T)=>Promise<T|null>
):Promise<T>{
 let asset=cache.current;
 if(asset){
  asset=await checkExisting(asset);
  cache.current=asset;
 }
 if(!asset){
  asset=await uploadSource();
  cache.current=asset;
 }
 if(asset.state==='processing'){
  const next=await waitReady(asset);
  cache.current=next;
  if(!next)throw new Error('原视频已不可用，请重新上传。');
  asset=next;
 }
 if(asset.state!=='ready'){
  cache.current=null;
  throw new Error('视频信息读取失败');
 }
 return asset;
}

export function synchronizedTrialTime(sourceTime:number,targetDuration:number):number|null{
 if(!Number.isFinite(sourceTime)||!Number.isFinite(targetDuration)||sourceTime<0||targetDuration<=0||sourceTime>targetDuration)return null;
 return sourceTime;
}

type PreviewPosition={currentTime:number;duration:number};
export class TrialPositionSync{
 private readonly assigned=new WeakMap<PreviewPosition,number>();
 sync(source:PreviewPosition,target:PreviewPosition,force=false){
  const expected=this.assigned.get(source);
  if(expected!==undefined){
   if(!force&&Math.abs(source.currentTime-expected)<=0.05)return;
   this.assigned.delete(source);
  }
  const next=synchronizedTrialTime(source.currentTime,target.duration);
  if(next!==null&&Math.abs(target.currentTime-next)>0.05){
   this.assigned.set(target,next);
   target.currentTime=next;
  }
 }
}
