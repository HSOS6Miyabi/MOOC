const $=id=>document.getElementById(id);
const labels={database:'数据库',local:'本地文件',objects:'S3 对象',backup:'备份',restore:'恢复',running:'执行中',completed:'已完成',failed:'失败',prepare:'准备',verify:'校验完整性',files:'恢复文件',complete:'完成'};
let current={jobs:[],backups:[]},sending=false,connected=false,refreshController=null;
let connectionError='',actionError='',backupSignature='',optionsSignature='',jobSignature='';
function element(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function size(n){return n>=1024**3?(n/1024**3).toFixed(2)+' GiB':n>=1024**2?(n/1024**2).toFixed(2)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';}
function time(value){return new Date(value).toLocaleString('zh-CN');}
function components(list){return list.map(c=>labels[c]||c).join('、');}
function reportError(){$('error').textContent=connectionError||actionError;$('error').hidden=!$('error').textContent;}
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
 $('backup').querySelector('button').disabled=busy;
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
 r.append(element('p',components(j.components)+' · '+(labels[j.phase]||j.phase)+' · '+j.progress+'%'));
 const p=element('progress');p.max=100;p.value=j.progress;p.setAttribute('aria-label','任务进度');
 r.append(p,element('small','编号：'+j.id));
 if(j.error)r.append(element('p',j.error,'error'));
 if(j.database)r.append(element('p','目标数据库：'+j.database));
 if(j.storage)r.append(element('p','目标文件目录：'+j.storage));
 return r;
}
function render(){
 const valid=current.backups.filter(b=>b.valid!==false);
 const running=current.jobs.filter(j=>j.status==='running');
 $('count').textContent=valid.length;
 $('bytes').textContent=size(valid.reduce((n,b)=>n+b.bytes,0));
 $('running').textContent=running.length;
 syncOptions();
 const nextBackups=JSON.stringify(current.backups);
 if(nextBackups!==backupSignature){
  const records=current.backups.map(b=>{
   const r=record(time(b.created_at),b.valid===false?'不可用':size(b.bytes));
   r.append(element('small','编号：'+b.id));
   if(b.valid===false){r.append(element('p',b.error||'备份清单不可用。','error'));return r;}
   r.append(element('p',components(b.components)+' · '+b.file_count+' 个文件'));
   const button=element('button','选择此备份');button.type='button';
   button.addEventListener('click',()=>{syncOptions();$('source').value=b.id;selectBackup();$('source').focus();});
   r.append(button);return r;
  });
  $('backups').replaceChildren(...(records.length?records:[element('p','暂无备份。')]));
  backupSignature=nextBackups;
 }
 const nextJobs=JSON.stringify(current.jobs);
 if(nextJobs!==jobSignature){
  const jobs=current.jobs.map(renderJob);
  $('jobs').replaceChildren(...(jobs.length?jobs:[element('p','暂无维护任务。')]));
  $('active-task').hidden=!running.length;
  $('active-task-records').replaceChildren(...running.map(renderJob));
  jobSignature=nextJobs;
 }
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
 }finally{clearTimeout(timer);if(refreshController===controller)refreshController=null;}
}
async function submit(body){
 if(sending||!connected||current.jobs.some(j=>j.status==='running'))return;
 sending=true;availability();actionError='';reportError();
 try{
  const response=await fetch('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json','X-Maintenance-Request':'1'},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error);
  $('confirm').value='';
  await refresh(true);
 }catch(e){actionError=e.message;reportError();}finally{sending=false;availability();}
}
$('backup').addEventListener('submit',e=>{e.preventDefault();if(!connected)return;const full=$('scope').value==='full';if(full&&!window.confirm('确认已停止所有应用服务及对象存储写入？'))return;void submit({kind:'backup',components:full?['database','local','objects']:['database']});});
$('restore').addEventListener('submit',e=>{e.preventDefault();const selected=[...document.querySelectorAll('[name=component]:checked')].map(e=>e.value);if(!connected||!selectedBackup()||!selected.length||$('confirm').value!=='RESTORE')return;void submit({kind:'restore',backup_id:$('source').value,components:selected,confirm:$('confirm').value});});
$('source').addEventListener('change',selectBackup);
$('source').addEventListener('blur',()=>{syncOptions();availability();});
$('restore').addEventListener('input',availability);
availability();void refresh();setInterval(()=>{if(!sending)void refresh();},3000);
