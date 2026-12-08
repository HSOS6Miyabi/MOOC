export type ClassSummary={assistant_enabled?:boolean;organization_id?:string|null;period_id?:string|null;organization_name?:string|null;period_name?:string|null;id:string;owner_id:string;owner_name?:string;owner_username?:string|null;owner_avatar_asset_id?:string|null;name:string;description:string;archived:boolean;my_role?:string;permissions?:string[]};
export type WorkspaceClass=ClassSummary&{my_role:'student'|'teacher'|'admin';pending_members:number;pending_alerts:number};
export type Task={id:string;class_id:string;title:string;mode:'homework'|'lab'|'exam';published:boolean;my_role:WorkspaceClass['my_role'];opens_at:string|null;closes_at:string|null;allow_late:boolean;late_until:string|null;max_attempts:number;evaluation_started:boolean;attempt_count:number;pending_grading:number;graded_count:number;submitted_count:number;working_count:number;submitted_students:number;working_deadline:string|null;roster_eligible?:boolean;secure_starts_at?:string|null;secure_ends_at?:string|null};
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
function earlier(a:number|null,b:number|null):number|null{return a===null?b:b===null?a:Math.min(a,b);}
function later(a:number|null,b:number|null):number|null{return a===null?b:b===null?a:Math.max(a,b);}
export function taskSchedule(task:Task){
 const normalClose=time(task.closes_at),secureEnd=time(task.secure_ends_at);
 const start=later(time(task.opens_at),time(task.secure_starts_at));
 const close=earlier(normalClose,secureEnd);
 const end=earlier((task.allow_late?time(task.late_until):null)??normalClose,secureEnd);
 return {start,close,end};
}
export function effectiveEnd(task:Task):number|null{return taskSchedule(task).end;}
export function taskStatus(task:Task,now:number):TaskStatus{
 const {start,close,end}=taskSchedule(task),working=time(task.working_deadline);
 if(task.my_role!=='student'){
  if(!task.published)return 'draft';
  if(task.pending_grading>0)return 'grading';
  if(start!==null&&start>now)return 'upcoming';
  return task.evaluation_started||(end!==null&&end<=now)?'closed':'open';
 }
 if(task.working_count>0){
  if(task.roster_eligible!==false&&working!==null&&working>now&&!task.evaluation_started&&(end===null||end>now)&&(start===null||start<=now))return 'working';
  return 'finalizing';
 }
 if(task.submitted_count>0)return task.pending_grading>0?'submitted':'graded';
 if(start!==null&&start>now)return 'upcoming';
 if(task.evaluation_started||(end!==null&&end<=now)||task.attempt_count>=task.max_attempts)return 'missed';
 return close!==null&&close<=now?'late':'todo';
}
export function actionable(status:TaskStatus):boolean{return ['draft','grading','working','todo','late'].includes(status);}
function deadlineForStatus(task:Task,status:TaskStatus):number|null{
 const {start,close,end}=taskSchedule(task);
 if(status==='working'||status==='finalizing')return time(task.working_deadline)??end;
 if(status==='upcoming')return start;
 if(status==='late')return end;
 return close??end;
}
export function nextDeadline(task:Task,now:number):number|null{return deadlineForStatus(task,taskStatus(task,now));}
const statusRank:Record<TaskStatus,number>={working:0,todo:1,late:1,grading:1,upcoming:2,draft:3,missed:3,finalizing:3,submitted:4,graded:4,closed:4,open:4};
const titleCollator=new Intl.Collator('zh-CN');
function taskOrder(task:Task,now:number){
 const status=taskStatus(task,now);
 return {task,rank:statusRank[status],deadline:deadlineForStatus(task,status)??Infinity};
}
function compareOrder(a:ReturnType<typeof taskOrder>,b:ReturnType<typeof taskOrder>):number{
 return a.rank-b.rank||a.deadline-b.deadline||titleCollator.compare(a.task.title,b.task.title)||a.task.id.localeCompare(b.task.id);
}
export function compareTasks(a:Task,b:Task,now:number):number{return compareOrder(taskOrder(a,now),taskOrder(b,now));}
export function sortTasks(tasks:Task[],now:number):Task[]{
 return tasks.map(task=>taskOrder(task,now)).sort(compareOrder).map(entry=>entry.task);
}
export function displayDate(value:string|number|null|undefined):string{
 const ms=typeof value==='number'?value:time(value);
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
 if(!task.published||task.roster_eligible===false)return [];
 const {start,close,end}=taskSchedule(task);
 const secureStart=time(task.secure_starts_at),secureEnd=time(task.secure_ends_at);
 const candidates:[string,string,number|null][]=[['open',start!==null&&start===secureStart?'安全考试开始':'开放',start]];
 if(close!==null&&(start===null||close>start))candidates.push(['close',close===secureEnd?'安全考试截止':'正常截止',close]);
 if(task.allow_late&&end!==close)candidates.push(['late',end===secureEnd?'安全考试截止':'迟交截止',end]);
 const working=time(task.working_deadline);
 if(task.my_role==='student'&&task.working_count>0&&working!==end)candidates.push(['attempt','本次作答截止',working]);
 const events:[string,string,number][]=[];
 for(const [kind,label,ms] of candidates){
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
