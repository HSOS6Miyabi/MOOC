const $=id=>document.getElementById(id);
const labels={database:'数据库',local:'本地文件',objects:'S3 对象',backup:'备份',restore:'恢复',running:'执行中',completed:'已完成',failed:'失败',prepare:'准备',verify:'校验完整性',files:'恢复文件',complete:'完成',planned:'待停机执行',cancelled:'已取消',awaiting_maintenance:'等待维护窗口',main:'管理后台',independent:'维护控制台',scheduled:'定时备份'};
let current={jobs:[],backups:[]},sending=false,connected=false,refreshController=null;
let connectionError='',actionError='',backupSignature='',optionsSignature='',jobSignature='',activeSignature='';
const historyFilters={backup:{from:'',to:'',status:'',kind:''},job:{from:'',to:'',status:'',kind:''}};
let scheduleRevision=null, scheduleOriginal=null;
const scheduleKeys=['enabled','frequency','time','timezone','weekday'];
const scheduleValue=s=>Object.fromEntries(scheduleKeys.map(k=>[k,s[k]]));
function scheduleDraft(){return {enabled:$('schedule-enabled').checked,frequency:$('schedule-frequency').value,time:$('schedule-time').value,timezone:$('schedule-timezone').value,weekday:Number($('schedule-weekday').value)};}
function scheduleDirty(){return scheduleOriginal!==null&&JSON.stringify(scheduleDraft())!==JSON.stringify(scheduleOriginal);}
function loadSchedule(){
 const s=current.schedule;if(!s)return;
 $('schedule-enabled').checked=s.enabled;$('schedule-frequency').value=s.frequency;$('schedule-time').value=s.time;$('schedule-timezone').value=s.timezone;$('schedule-weekday').value=String(s.weekday);
 scheduleRevision=s.revision;scheduleOriginal=scheduleValue(s);
}
function renderSchedule(){
 const s=current.schedule;
 if(s&&(scheduleRevision===null||(!scheduleDirty()&&scheduleRevision!==s.revision)))loadSchedule();
 $('schedule-weekday-field').hidden=$('schedule-frequency').value!=='weekly';
 const conflict=!!s&&scheduleRevision!==s.revision;
 $('schedule-conflict').hidden=!conflict;
 $('schedule-next').textContent=s?((s.error?s.error+'；':'')+'已保存计划：'+(s.enabled?(s.frequency==='daily'?'每天':'每周')+' '+s.time+'（'+s.timezone+'）':'已停用')+'；下次执行：'+(s.next_run_at?time(s.next_run_at)+'（本机时间）':'—')):'正在读取备份计划。';
 for(const field of $('schedule').querySelectorAll('input,select'))field.disabled=!connected||sending||!s;
 $('save-schedule').disabled=!connected||sending||!s||(!scheduleDirty()&&!s.error)||conflict;
 $('reset-schedule').disabled=sending||!s||(!scheduleDirty()&&!conflict);
}

function element(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function size(n){return n>=1024**3?(n/1024**3).toFixed(2)+' GiB':n>=1024**2?(n/1024**2).toFixed(2)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';}
function time(value){return new Date(value).toLocaleString('zh-CN');}
function components(list){return list.map(c=>labels[c]||c).join('、');}
function reportError(){$('error').textContent=connectionError||pushError||actionError;$('error').hidden=!$('error').textContent;}
function record(title,tag){const box=element('article',undefined,'record'),head=element('div',undefined,'record-head');head.append(element('strong',title),element('span',tag,'tag'));box.append(head);return box;}
function selectedBackup(){return current.backups.find(b=>b.id===$('source').value&&b.valid!==false);}
function availability(){
 const b=selectedBackup(),busy=!connected||sending||current.jobs.some(j=>j.status==='running');
 for(const input of document.querySelectorAll('[name=component]')){
  const allowed=b?.components.includes(input.value);input.disabled=!allowed||sending;if(!allowed)input.checked=false;
 }
 const selected=[...document.querySelectorAll('[name=component]:checked')].map(e=>e.value);
 $('scope').disabled=sending;
 $('source').disabled=sending;
 $('confirm').disabled=sending;
 $('backup').querySelector('button').disabled=busy||($('scope').value==='full'&&!!current.plan);
 $('execute-plan').disabled=busy||!current.plan;
 $('cancel-plan').disabled=!connected||sending||!current.plan;
 renderSchedule();
 $('restore-button').disabled=busy||!b||$('confirm').value!=='RESTORE'||!selected.length;
 $('restore-summary').textContent=!b?'选择备份后可指定恢复范围。':!selected.length?'请至少选择一项数据。':selected.length===3?'将创建独立数据库和文件目录。':selected.includes('database')?'仅恢复部分数据。使用新数据库前须补齐对应文件。':'仅恢复选定文件至独立目录，不创建数据库。';
}
function syncOptions(){
 const available=current.backups.filter(b=>b.valid!==false);
 const signature=JSON.stringify(available.map(b=>[b.id,b.created_at,b.components]));
 if(signature===optionsSignature||document.activeElement===$('source'))return;
 const value=$('source').value;
 const options=[new Option('选择备份',''),...available.map(b=>new Option(time(b.created_at)+' · '+components(b.components),b.id))];
 $('source').replaceChildren(...options);
 $('source').value=available.some(b=>b.id===value)?value:'';
 optionsSignature=signature;
}
function renderJob(j){
 const r=record(labels[j.kind]+' · '+time(j.created_at),labels[j.status]);
 r.dataset.jobId=j.id;
 const failed=j.status==='failed';const phase=failed?'已结束（失败）':(labels[j.phase]||j.phase);
 r.append(element('p',components(j.components)+' · '+(labels[j.source||'independent'])+' · '+phase+' · '+j.progress+'%'+(failed?'（阶段进度）':'')));
 const p=element('progress');p.max=100;p.value=j.progress;p.setAttribute('aria-label',failed?'失败任务的阶段进度':'任务进度');if(failed)p.classList.add('failed-job-progress');
 r.append(p,element('small','编号：'+j.id));
 if(j.error)r.append(element('p',j.error,'error'));
 if(j.database)r.append(element('p','目标数据库：'+j.database));
 if(j.storage)r.append(element('p','目标文件目录：'+j.storage));
 return r;
}
function utcHistoryDay(record){
 const value=record.history_utc_timestamp;
 return typeof value==='string'?value.slice(0,10):null;
}
function historyRows(records,prefix){
 const f=historyFilters[prefix];
 const rows=records.filter(record=>{
  if(f.from||f.to){const day=utcHistoryDay(record);if(!day||(f.from&&day<f.from)||(f.to&&day>f.to))return false;}
  if(f.kind&&record.kind!==f.kind)return false;
  return !f.status||(prefix==='backup'?(record.valid!==false)===(f.status==='available'):record.status===f.status);
 });
 if(f.from||f.to)rows.sort((a,b)=>a.history_utc_timestamp===b.history_utc_timestamp?(a.id===b.id?0:a.id<b.id?1:-1):a.history_utc_timestamp<b.history_utc_timestamp?1:-1);
 return rows;
}
for(const prefix of ['backup','job']){
 const form=$(prefix+'-history-filter'),error=$(prefix+'-history-error');
 form.addEventListener('submit',event=>{event.preventDefault();const from=$(prefix+'-from').value,to=$(prefix+'-to').value;if(from&&to&&from>to){error.textContent='开始日期不能晚于结束日期';error.hidden=false;return;}error.hidden=true;historyFilters[prefix]={from,to,status:$(prefix+'-status').value,kind:prefix==='job'?$('job-kind').value:''};if(current)render();});
 $(prefix+'-history-reset').addEventListener('click',()=>{form.reset();error.hidden=true;historyFilters[prefix]={from:'',to:'',status:'',kind:''};if(current)render();});
}
function render(){
 const valid=current.backups.filter(b=>b.valid!==false);
 const running=current.jobs.filter(j=>j.status==='running');
 $('count').textContent=valid.length;
 $('bytes').textContent=size(valid.reduce((n,b)=>n+b.bytes,0));
 $('running').textContent=running.length;
 $('pending-plan').hidden=!current.plan;
 $('plan-info').textContent=current.plan?'申请时间：'+time(current.plan.created_at)+' · 编号：'+current.plan.id:'';
 syncOptions();
 const filteredBackups=historyRows(current.backups,'backup'),nextBackups=JSON.stringify(filteredBackups);
 if(nextBackups!==backupSignature){
  const records=filteredBackups.map(b=>{
   const r=record(time(b.created_at),b.valid===false?'不可用':size(b.bytes));
   r.append(element('small','编号：'+b.id));
   if(b.valid===false){if(b.history_time_source==='directory_mtime')r.append(element('small','目录修改时间（创建时间未知）'));r.append(element('p',b.error||'备份清单不可用。','error'));return r;}
   r.append(element('p',components(b.components)+' · '+b.file_count+' 个文件'));
   const button=element('button','选择此备份');button.type='button';
   button.addEventListener('click',()=>{syncOptions();$('source').value=b.id;selectBackup();$('source').focus();});
   r.append(button);return r;
  });
  $('backups').replaceChildren(...(records.length?records:[element('p','暂无备份。')]));
  backupSignature=nextBackups;
 }
 const filteredJobs=historyRows(current.jobs,'job'),nextJobs=JSON.stringify(filteredJobs);
 if(nextJobs!==jobSignature){
  const jobs=filteredJobs.map(renderJob);
  $('jobs').replaceChildren(...(jobs.length?jobs:[element('p','暂无维护任务。')]));
  jobSignature=nextJobs;
 }
 const nextActive=JSON.stringify(running);if(nextActive!==activeSignature){$('active-task').hidden=!running.length;$('active-task-records').replaceChildren(...running.map(renderJob));activeSignature=nextActive;}
 availability();
}
function selectBackup(){const b=selectedBackup();for(const input of document.querySelectorAll('[name=component]'))input.checked=!!b?.components.includes(input.value);$('confirm').value='';availability();}
async function refresh(force=false){
 if(refreshController&&!force)return;
 refreshController?.abort();
 const controller=new AbortController();refreshController=controller;
 const timer=setTimeout(()=>controller.abort(),10000);
 try{
  const response=await fetch('/api/state',{cache:'no-store',signal:controller.signal});
  if(!response.ok)throw Error('无法读取维护状态。');
  const state=await response.json();
  if(refreshController!==controller)return;
  current=state;connected=true;connectionError='';$('connection').textContent='服务已连接';render();reportError();
 }catch(e){
  if(refreshController!==controller)return;
  connected=false;connectionError='维护服务连接中断，请检查连接。';$('connection').textContent='连接中断';reportError();availability();
 }finally{clearTimeout(timer);if(refreshController===controller){refreshController=null;drainRefresh();}}
}
async function submit(body,path='/api/jobs',idleRequired=true){
 if(sending||!connected||(idleRequired&&current.jobs.some(j=>j.status==='running')))return;
 sending=true;availability();actionError='';reportError();
 try{
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Maintenance-Request':'1'},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error);
  if(path==='/api/jobs')$('confirm').value='';
  if(path==='/api/schedule'){current.schedule=result;loadSchedule();}
  refreshPending=false;await refresh(true);
 }catch(e){actionError=e.message;reportError();}finally{sending=false;availability();drainRefresh();}
}
$('backup').addEventListener('submit',e=>{e.preventDefault();if(!connected)return;const full=$('scope').value==='full';if(full&&!window.confirm('确认已停止所有应用服务及对象存储写入？'))return;void submit({kind:'backup',components:full?['database','local','objects']:['database']});});
$('restore').addEventListener('submit',e=>{e.preventDefault();const selected=[...document.querySelectorAll('[name=component]:checked')].map(e=>e.value);if(!connected||!selectedBackup()||!selected.length||$('confirm').value!=='RESTORE')return;void submit({kind:'restore',backup_id:$('source').value,components:selected,confirm:$('confirm').value});});
$('execute-plan').addEventListener('click',()=>{if(current.plan&&window.confirm('确认已停止所有应用服务及对象存储写入？'))void submit({id:current.plan.id,confirm:'FULL_BACKUP'},'/api/plan/execute');});
$('cancel-plan').addEventListener('click',()=>{if(current.plan&&window.confirm('取消待执行的完整备份申请？'))void submit({id:current.plan.id},'/api/plan/cancel',false);});
$('scope').addEventListener('change',availability);
$('schedule').addEventListener('input',renderSchedule);
$('schedule').addEventListener('change',renderSchedule);
$('schedule').addEventListener('submit',e=>{e.preventDefault();if($('save-schedule').disabled)return;void submit({...scheduleDraft(),revision:scheduleRevision},'/api/schedule',false);});
$('reset-schedule').addEventListener('click',()=>{loadSchedule();renderSchedule();});
$('source').addEventListener('change',selectBackup);
$('source').addEventListener('blur',()=>{syncOptions();availability();});
$('restore').addEventListener('input',availability);
let pushSource=null,pushTimer=null,pushHandshake=null,pushAttempts=0,pushError='',refreshPending=false;
const pushBackoff=[300,900,2000,5000];
function closePush(){
 clearTimeout(pushTimer);clearTimeout(pushHandshake);pushTimer=pushHandshake=null;
 pushSource?.close();pushSource=null;
}
function queueRefresh(){refreshPending=true;drainRefresh();}
function drainRefresh(){
 if(!refreshPending||sending||refreshController||document.hidden)return;
 refreshPending=false;void refresh();
}
function failedPush(current){
 if(current!==pushSource)return;
 closePush();
 if(document.hidden)return;
 if(pushAttempts<pushBackoff.length)pushTimer=setTimeout(createPush,pushBackoff[pushAttempts++]);
 else{pushError='实时维护状态连接中断，请重新连接。';connected=false;$('connection').textContent='连接中断';reportError();availability();}
}
function createPush(){
 if(document.hidden||pushSource)return;
 let source;
 try{source=new EventSource('/api/events');}catch{failedPush(null);return;}
 pushSource=source;
 pushHandshake=setTimeout(()=>failedPush(source),12000);
 source.addEventListener('ready',()=>{
  if(source!==pushSource)return;
  clearTimeout(pushHandshake);pushHandshake=null;pushError='';reportError();queueRefresh();
 });
 source.addEventListener('refresh',()=>{if(source===pushSource)queueRefresh();});
 source.onerror=()=>failedPush(source);
}
function visibility(){
 closePush();refreshController?.abort();refreshController=null;
 if(!document.hidden){pushAttempts=0;createPush();}
}
const reconnectButton=element('button','刷新 / 重新连接');
reconnectButton.type='button';
reconnectButton.addEventListener('click',()=>{queueRefresh();if(!pushSource){closePush();pushAttempts=0;createPush();}});
$('connection').parentElement.append(reconnectButton);
document.addEventListener('visibilitychange',visibility);
window.addEventListener('pagehide',()=>{closePush();refreshController?.abort();refreshController=null;});
window.addEventListener('pageshow',()=>{if(!pushSource&&!pushTimer&&!document.hidden){pushAttempts=0;createPush();}});
availability();queueRefresh();createPush();
