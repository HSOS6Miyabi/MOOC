export type ClassSummary={assistant_enabled?:boolean;organization_id?:string|null;period_id?:string|null;organization_name?:string|null;period_name?:string|null;id:string;owner_id:string;owner_name?:string;owner_username?:string|null;owner_avatar_asset_id?:string|null;name:string;description:string;archived:boolean;my_role?:string;permissions?:string[]};
export type WorkspaceClass=ClassSummary&{my_role:'student'|'teacher'|'admin';pending_members:number;pending_alerts:number};
export type Task={id:string;class_id:string;title:string;mode:'homework'|'lab'|'exam';published:boolean;my_role:WorkspaceClass['my_role'];opens_at:string|null;closes_at:string|null;allow_late:boolean;late_until:string|null;max_attempts:number;evaluation_started:boolean;attempt_count:number;pending_grading:number;graded_count:number;submitted_count:number;working_count:number;submitted_students:number;working_deadline:string|null};
export type WorkspaceData={server_time:string;classes:WorkspaceClass[];items:Task[]};
export type TaskStatus='draft'|'grading'|'upcoming'|'working'|'finalizing'|'todo'|'late'|'submitted'|'graded'|'missed'|'closed'|'open';
export const statusLabels:Record<TaskStatus,string>={draft:'待发布',grading:'待完成评分',upcoming:'未开放',working:'作答中',finalizing:'等待系统提交',todo:'待完成',late:'可迟交',submitted:'已提交',graded:'已评分',missed:'已截止（未提交）',closed:'已结束',open:'进行中'};
export const modeLabels={homework:'作业',lab:'实验',exam:'考试'};
export const roleLabels:Record<string,string>={student:'学生',teacher:'教师',admin:'管理员',delegate:'授权管理'};
export function time(value:string|null|undefined):number|null{
 if(!value)return null;
 const ms=Date.parse(value);
 return Number.isFinite(ms)?ms:null;
}
export function effectiveEnd(task:Task):number|null{return (task.allow_late?time(task.late_until):null)??time(task.closes_at);}
export function taskStatus(task:Task,now:number):TaskStatus{
 const start=time(task.opens_at),end=effectiveEnd(task),close=time(task.closes_at),working=time(task.working_deadline);
 if(task.my_role!=='student'){
  if(!task.published)return 'draft';
  if(task.pending_grading>0)return 'grading';
  if(start!==null&&start>now)return 'upcoming';
  return task.evaluation_started||(end!==null&&end<=now)?'closed':'open';
 }
 if(task.working_count>0){
  if(working!==null&&working>now&&!task.evaluation_started&&(end===null||end>now)&&(start===null||start<=now))return 'working';
  return 'finalizing';
 }
 if(task.submitted_count>0)return task.pending_grading>0?'submitted':'graded';
 if(start!==null&&start>now)return 'upcoming';
 if(task.evaluation_started||(end!==null&&end<=now)||task.attempt_count>=task.max_attempts)return 'missed';
 return close!==null&&close<=now?'late':'todo';
}
export function actionable(status:TaskStatus):boolean{return ['draft','grading','working','todo','late'].includes(status);}
export function nextDeadline(task:Task,now:number):number|null{
 const status=taskStatus(task,now);
 if(status==='working'||status==='finalizing')return time(task.working_deadline)??effectiveEnd(task);
 if(status==='upcoming')return time(task.opens_at);
 if(status==='late')return effectiveEnd(task);
 return time(task.closes_at)??effectiveEnd(task);
}
export function compareTasks(a:Task,b:Task,now:number):number{
 const rank=(task:Task)=>{const s=taskStatus(task,now);return s==='working'?0:s==='todo'||s==='late'||s==='grading'?1:s==='upcoming'?2:s==='draft'||s==='missed'||s==='finalizing'?3:4;};
 return rank(a)-rank(b)||(nextDeadline(a,now)??Infinity)-(nextDeadline(b,now)??Infinity)||a.title.localeCompare(b.title,'zh-CN')||a.id.localeCompare(b.id);
}
export function displayDate(value:string|null|undefined):string{
 const ms=time(value);
 return ms===null?'未设置':new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(ms);
}
const escapeIcs=(value:string)=>value.replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
const utc=(ms:number)=>new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
function fold(line:string):string{
 const encoder=new TextEncoder();let part='',size=0;const lines:string[]=[];
 for(const ch of line){const n=encoder.encode(ch).length;if(size+n>75){lines.push(part);part=' ';size=1;}part+=ch;size+=n;}
 lines.push(part);return lines.join('\r\n');
}
function futureCalendarEvents(task:Task,now:number):[string,string,number][]{
 if(!task.published)return [];
 const candidates:[string,string,string|null][]=[['open','开放',task.opens_at],['close','正常截止',task.closes_at]];
 if(task.allow_late&&time(task.late_until)!==time(task.closes_at))candidates.push(['late','迟交截止',task.late_until]);
 if(task.my_role==='student'&&task.working_count>0&&time(task.working_deadline)!==effectiveEnd(task))candidates.push(['attempt','本次作答截止',task.working_deadline]);
 const events:[string,string,number][]=[];
 for(const [kind,label,value] of candidates){
  const ms=time(value);
  if(ms!==null&&ms>now)events.push([kind,label,ms]);
 }
 return events;
}
export function calendarCount(tasks:Task[],now:number):number{
 return tasks.reduce((count,task)=>count+futureCalendarEvents(task,now).length,0);
}
export function calendarFile(tasks:Task[],classes:WorkspaceClass[],now:number):{content:string;count:number}{
 const names=new Map(classes.map(c=>[c.id,c.name]));
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SmartCourse//Teaching Workspace//ZH-CN','CALSCALE:GREGORIAN','METHOD:PUBLISH'];
 let count=0;
 for(const task of tasks){
  for(const [kind,label,ms] of futureCalendarEvents(task,now)){
   lines.push('BEGIN:VEVENT','UID:'+task.id+'-'+kind+'@smartcourse','DTSTAMP:'+utc(now),'DTSTART:'+utc(ms),'SUMMARY:'+escapeIcs(task.title+' · '+label),'DESCRIPTION:'+escapeIcs(names.get(task.class_id)??''),'END:VEVENT');count++;
  }
 }
 lines.push('END:VCALENDAR');
 return {content:lines.map(fold).join('\r\n')+'\r\n',count};
}

export type WorkspacePreferences={search:string;classId:string;role:string;mode:string;status:string;page:number;advanced:boolean;section:'tasks'|'notices'};
export function defaultWorkspacePreferences():WorkspacePreferences{return {search:'',classId:'',role:'',mode:'',status:'',page:1,advanced:false,section:'tasks'};}
