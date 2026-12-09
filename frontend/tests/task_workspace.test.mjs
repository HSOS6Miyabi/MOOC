import test from 'node:test';
import assert from 'node:assert/strict';
import {csvText} from '../src/lib/export.ts';
import {taskStatus,actionable,compareTasks,sortTasks,effectiveEnd,taskSchedule,nextDeadline,calendarCount,calendarFile,time} from '../src/lib/taskWorkspace.ts';

const now=Date.parse('2026-12-05T04:00:00Z'),at=n=>new Date(now+n*60000).toISOString();
const task={id:'a',class_id:'c',title:'实验',mode:'lab',published:true,my_role:'student',opens_at:null,closes_at:at(30),allow_late:false,late_until:null,max_attempts:2,evaluation_started:false,attempt_count:0,pending_grading:0,graded_count:0,submitted_count:0,working_count:0,submitted_students:0,working_deadline:null};
const status=(overrides={},atTime=now)=>taskStatus({...task,...overrides},atTime);
test('opening, normal deadline, lateness and end boundaries',()=>{
 assert.equal(status(),'todo');
 assert.equal(status({opens_at:at(1)}),'upcoming');
 assert.equal(status({opens_at:at(0)}),'todo');
 assert.equal(status({},now+30*60000),'missed');
 assert.equal(status({allow_late:true,late_until:at(60)},now+30*60000),'late');
 assert.equal(status({allow_late:true,late_until:at(60)},now+60*60000),'missed');
 assert.equal(effectiveEnd({...task,allow_late:true,late_until:null}),time(task.closes_at));
 assert.equal(status({evaluation_started:true}),'missed');
 assert.equal(status({attempt_count:2}),'missed');
 assert.equal(actionable('missed'),false);
});
test('working deadline, finalization, submitted and graded attempts',()=>{
 assert.equal(status({attempt_count:1,working_count:1,working_deadline:at(1)}),'working');
 assert.equal(status({attempt_count:1,working_count:1,working_deadline:at(0)}),'finalizing');
 assert.equal(status({attempt_count:1,submitted_count:1,pending_grading:1}),'submitted');
 assert.equal(status({attempt_count:1,submitted_count:1,graded_count:1}),'graded');
 assert.equal(status({attempt_count:2,submitted_count:1,graded_count:1,working_count:1,working_deadline:at(5)}),'working');
});
test('management status independent of own submissions',()=>{
 assert.equal(status({my_role:'teacher',published:false}),'draft');
 assert.equal(status({my_role:'teacher',pending_grading:2,closes_at:at(-1)}),'grading');
 assert.equal(status({my_role:'admin',opens_at:at(1)}),'upcoming');
 assert.equal(status({my_role:'teacher'}),'open');
 assert.equal(status({my_role:'teacher',closes_at:at(0)}),'closed');
});
test('urgent work first, deterministic ordering and no-deadline tasks',()=>{
 const tasks=[{...task,id:'none',closes_at:null},{...task,id:'late',closes_at:at(-1),allow_late:true,late_until:at(3)},{...task,id:'next',closes_at:at(5)},{...task,id:'working',working_count:1,working_deadline:at(10)}];
 assert.deepEqual(tasks.sort((a,b)=>compareTasks(a,b,now)).map(x=>x.id),['working','late','next','none']);
});
test('calendar UTC, escaped text, UTF-8 folding, excludes past and drafts',()=>{
 const titles='课程,作业;实验\\备注\n'+ '长标题'.repeat(30);
 const item={...task,title:titles,opens_at:at(-1),closes_at:at(30),allow_late:true,late_until:at(60),working_count:1,working_deadline:at(15)};
 const classes=[{id:'c',name:'教学,班'}];
 const {content,count}=calendarFile([item,{...item,id:'draft',published:false}],classes,now);
 assert.equal(count,3);
 assert(content.endsWith('END:VCALENDAR\r\n'));
 assert(content.includes('DTSTART:20261205T043000Z'));
 assert(content.includes('DESCRIPTION:教学\\,班'));
 const unfolded=content.replace(/\r\n /g,'');
 assert(unfolded.includes('SUMMARY:课程\\,作业\\;实验\\\\备注\\n'));
 assert(!unfolded.includes('UID:draft'));
 assert(!unfolded.includes('UID:a-open'));
 assert.equal((unfolded.match(/BEGIN:VEVENT/g)||[]).length,3);
 assert(content.split('\r\n').every(line=>Buffer.byteLength(line,'utf8')<=75));
 assert.equal(calendarFile([{...task,closes_at:at(0)}],classes,now).count,0);
});

test('CSV exports quote fields, keep numeric values and treat formula-like text literally',()=>{
 const cells=['姓名','含"引号",逗号','普通\n换行',null,-2,0,'=1+1','  +1+1','\t普通文本','\n@value','\ufeff-1','＝1+1','＋1','＠value','－1','安全文本'];
 const output=csvText(['列'],[cells]);
 assert.equal(output,'\ufeff"列"\r\n'+[
  '"姓名"','"含""引号"",逗号"','"普通\n换行"','""','"-2"','"0"',
  '"\'=1+1"','"\'  +1+1"','"\'\t普通文本"','"\'\n@value"','"\'\ufeff-1"',
  '"\'＝1+1"','"\'＋1"','"\'＠value"','"\'－1"','"安全文本"'
 ].join(','));
});

test('calendar event count matches export for deadlines, drafts and invalid dates',()=>{
 const tasks=[task,
  {...task,id:'late',allow_late:true,late_until:at(60),working_count:1,working_deadline:at(15)},
  {...task,id:'same',allow_late:true,late_until:task.closes_at,working_count:1,working_deadline:task.closes_at},
  {...task,id:'draft',published:false},
  {...task,id:'past',closes_at:at(-1)},
  {...task,id:'invalid',closes_at:'invalid'},
 ];
 assert.equal(calendarCount(tasks,now),5);
 assert.equal(calendarCount(tasks,now),calendarFile(tasks,[],now).count);
 assert.equal(calendarCount(tasks,now+60*60000),0);
});

test('secure exam window determines availability, deadlines and calendar events',()=>{
 const secured={...task,mode:'exam',closes_at:at(90),secure_starts_at:at(20),secure_ends_at:at(50),roster_eligible:true};
 assert.deepEqual(taskSchedule(secured),{start:time(at(20)),close:time(at(50)),end:time(at(50))});
 assert.equal(taskStatus(secured,now),'upcoming');
 assert.equal(nextDeadline(secured,now),time(at(20)));
 assert.equal(taskStatus(secured,time(at(20))),'todo');
 assert.equal(nextDeadline(secured,time(at(20))),time(at(50)));
 assert.equal(taskStatus(secured,time(at(50))),'missed');
 assert.equal(taskStatus({...secured,my_role:'teacher'},time(at(50))),'closed');
 const calendar=calendarFile([secured],[],now);
 assert.equal(calendar.count,2);
 assert(calendar.content.includes('安全考试开始'));
 assert(calendar.content.includes('安全考试截止'));
 assert(calendar.content.includes('DTSTART:20261205T042000Z'));
 assert(calendar.content.includes('DTSTART:20261205T045000Z'));
 assert(!calendar.content.includes('DTSTART:20261205T053000Z'));
 const historic={...secured,roster_eligible:false,attempt_count:1,submitted_count:1,graded_count:1};
 assert.equal(taskStatus(historic,now),'graded');
 assert.equal(calendarCount([historic],now),0);
});

test('late submission deadlines respect the secure exam window',()=>{
 const secured={...task,mode:'exam',closes_at:at(30),allow_late:true,late_until:at(90),secure_starts_at:at(20),secure_ends_at:at(50)};
 assert.equal(taskStatus(secured,time(at(30))),'late');
 assert.equal(effectiveEnd(secured),time(at(50)));
 assert.equal(calendarCount([secured],now),3);
 const lateOnly={...secured,secure_starts_at:at(40)};
 assert.equal(taskStatus(lateOnly,now),'upcoming');
 assert.equal(taskStatus(lateOnly,time(at(40))),'late');
 const calendar=calendarFile([lateOnly],[],now);
 assert.equal(calendar.count,2);
 assert(!calendar.content.includes('DTSTART:20261205T043000Z'));
 assert(calendar.content.includes('安全考试截止'));
});

test('large task lists compute date-based sort keys once per task without changing ordering',t=>{
 const tasks=Array.from({length:512},(_,i)=>({...task,id:String(i),title:['实验','作业','考试'][i%3],opens_at:at(i%7-3),closes_at:at(i%31+1),secure_starts_at:at(i%5),secure_ends_at:at(i%23+7),allow_late:i%2===0,late_until:at(50),working_count:i%11===0?1:0,working_deadline:at(5)}));
 const original=tasks.map(item=>item.id);
 const expected=[...tasks].sort((a,b)=>compareTasks(a,b,now)).map(item=>item.id);
 let parses=0;
 const parse=Date.parse;
 t.mock.method(Date,'parse',value=>{parses++;return parse(value);});
 assert.deepEqual(sortTasks(tasks,now).map(item=>item.id),expected);
 assert(parses<=12*tasks.length,`expected linear date parsing, got ${parses}`);
 assert.deepEqual(tasks.map(item=>item.id),original);
});
