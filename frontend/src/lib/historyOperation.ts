export class HistoryOperation{
 private controller:AbortController|null=null;

 get active():boolean{return this.controller!==null;}

 begin():AbortController|null{
  if(this.controller)return null;
  const controller=new AbortController();
  this.controller=controller;
  return controller;
 }

 isCurrent(controller:AbortController):boolean{
  return this.controller===controller&&!controller.signal.aborted;
 }

 finish(controller:AbortController):boolean{
  if(!this.isCurrent(controller))return false;
  this.controller=null;
  return true;
 }

 cancel():boolean{
  const controller=this.controller;
  this.controller=null;
  controller?.abort();
  return controller!==null;
 }
}
