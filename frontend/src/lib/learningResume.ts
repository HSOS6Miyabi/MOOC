export class LearningResume{
 private position:number|null=null;
 private started=false;

 get pending():number|null{return this.position;}

 beginPlayback(){this.started=true;this.position=null;}

 prepare(savedPosition:number,currentPosition:number):boolean{
  if(this.started||currentPosition>0||!Number.isFinite(savedPosition)||savedPosition<=0)return false;
  this.position=savedPosition;return true;
 }

 restore(duration:number):number|null{
  const position=this.position;
  this.position=null;
  return position!==null&&Number.isFinite(duration)&&position<duration?position:null;
 }
}
