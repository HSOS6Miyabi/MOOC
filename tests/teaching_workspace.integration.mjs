import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';

const db=process.env.DATABASE_URL;
assert.ok(db,'DATABASE_URL required');
const storage=mkdtempSync(path.join(tmpdir(),'smartcourse-teaching-'));
const apiPort=18424,origin='http://127.0.0.1:'+apiPort,modelPort=18425;
const suffix=randomUUID().slice(0,8),teacher=randomUUID(),student=randomUUID(),outsider=randomUUID(),admin=randomUUID(),classId=randomUUID(),otherClass=randomUUID(),collection=randomUUID(),video=randomUUID(),asset=randomUUID(),job=randomUUID();
const token={teacher:randomUUID(),student:randomUUID(),outsider:randomUUID(),admin:randomUUID()};
const sql=(s)=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq','-c',s],{encoding:'utf8'}).trim();
const req=async(role,p,method='GET',body,expected=200)=>{
 const r=await fetch(origin+'/api/v1'+p,{method,headers:{cookie:'smartcourse_session='+token[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const value=await r.json();assert.equal(r.status,expected,p+' '+JSON.stringify(value));return value;
};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let calls=[];
const model=http.createServer(async(r,s)=>{
 let input='';for await(const chunk of r)input+=chunk;
 let data;try{data=JSON.parse(input);}catch{s.writeHead(400).end();return;}
 calls.push({...data,endpoint:r.url});const prompt=(data.messages??data.input)[0].content;
 const output=prompt.includes('生成 JSON 对象')?JSON.stringify({questions:[{type:'single',prompt:'Java 类型?',options:[{id:'A',text:'int'},{id:'B',text:'no'}],answer:'A',topics:['Java'],explanation:'int 是基本类型'},{type:'fill',prompt:'填写关键字',answer:['class'],topics:['Java']},{type:'open',prompt:'解释 Java',explanation:'评分要点',topics:['Java']}]}) : '## 示例教学草稿\n教学目标与评价';
 const effort=data.reasoning?.effort??data.reasoning_effort;
 const reasoning=effort&&effort!=='none'?'REASONING_FIXTURE':'';
 const responses=r.url.endsWith('/responses');
 const result=responses?{status:'completed',output:[{type:'reasoning',summary:[{type:'summary_text',text:reasoning}]},{type:'message',role:'assistant',content:[{type:'output_text',text:output}]}],usage:{input_tokens:4,output_tokens:8,total_tokens:12}}:{choices:[{message:{content:output,reasoning_content:reasoning},finish_reason:'stop'}],usage:{prompt_tokens:4,completion_tokens:8,total_tokens:12}};
 if(data.stream){
  s.writeHead(200,{'content-type':'text/event-stream'});
  if(responses)s.end('data: '+JSON.stringify({type:'response.completed',response:result})+'\n\n');
  else{
   for(const delta of [{reasoning_content:reasoning},{content:output}])s.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
   s.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:result.usage})+'\n\ndata: [DONE]\n\n');
  }
 }else{s.writeHead(200,{'content-type':'application/json'});s.end(JSON.stringify(result));}
});
let proc;
try{
 await new Promise((resolve,reject)=>{model.once('error',reject);model.listen(modelPort,'127.0.0.1',resolve);});
 proc=spawn(process.argv[2]||'target/debug/smartcourse',[],{env:{...process.env,BIND_ADDRESS:'127.0.0.1:'+apiPort,PUBLIC_URL:origin,STORAGE_PATH:storage,AI_BASE_URL:'http://127.0.0.1:'+modelPort+'/v1',AI_MODEL:'test-teaching-model',AI_API_KEY:'test-secret',ASSISTANT_RATE_LIMIT_PER_MINUTE:'30'},stdio:'inherit'});
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(origin+'/api/v1/health')).ok){ready=true;break;}}catch{}await delay(250);}
 assert.ok(ready,'API started');
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES ('"+teacher+"','teaching-teacher-"+suffix+"','Teacher','teacher'),('"+student+"','teaching-student-"+suffix+"','Student','student'),('"+outsider+"','teaching-other-"+suffix+"','Other','teacher'),('"+admin+"','teaching-admin-"+suffix+"','Admin','admin');"+
 "INSERT INTO sessions(token,user_id,expires_at) VALUES "+Object.entries(token).map(([role,value])=>"('"+value+"','"+({teacher,student,outsider,admin}[role])+"',now()+interval '1 day')").join(',')+";"+
 "INSERT INTO classes(id,owner_id,name) VALUES ('"+classId+"','"+teacher+"','Teaching "+suffix+"'),('"+otherClass+"','"+outsider+"','Other "+suffix+"');"+
 "INSERT INTO members(class_id,user_id,role) VALUES ('"+classId+"','"+teacher+"','teacher'),('"+classId+"','"+student+"','student'),('"+otherClass+"','"+outsider+"','teacher');"+
 "INSERT INTO collections(id,owner_id,kind,name,published) VALUES ('"+collection+"','"+teacher+"','course','Teaching materials',true);"+
 "INSERT INTO class_collections(class_id,collection_id) VALUES ('"+classId+"','"+collection+"');"+
 "INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES ('"+asset+"','"+teacher+"','clip.mp4','test-clip-"+suffix+"','video/mp4','ready','{\"duration\":10800}');"+
 "INSERT INTO items(id,collection_id,title,kind,asset_id,body_markdown) VALUES ('"+video+"','"+collection+"','Java lecture','video','"+asset+"','Java teaching source'),('"+randomUUID()+"','"+collection+"','Duplicate video','video','"+asset+"','');"+
 "INSERT INTO jobs(id,kind,payload,status,owner_id,class_id,error) VALUES ('"+job+"','video','{}','failed','"+teacher+"','"+classId+"','synthetic failure');");
 const w='/classes/'+classId+'/teaching-drafts',c='/classes/'+classId+'/construction';
 await req('admin','/admin/ai-settings','PATCH',{base_url:'http://127.0.0.1:'+modelPort+'/v1',model:'test-teaching-model',api_key:'test-secret',assistant_rate_limit_per_minute:30});
 await req('student',w,'GET',undefined,403);await req('outsider',w,'GET',undefined,403);
 await req('student',c,'GET',undefined,403);await req('outsider',c,'GET',undefined,403);
 await req('teacher','/admin/overview','GET',undefined,403);
 const render='/classes/'+classId+'/teaching-render';
 await req('student',render,'POST',{sections:['# Secret']},403);
 const rendered=await req('teacher',render,'POST',{sections:['## Example\n\n**bold**\n\n![image](https://example.test/img.png)']});
 assert.ok(rendered.sections[0].includes('<h2>Example</h2>')&&rendered.sections[0].includes('<strong>bold</strong>')&&!rendered.sections[0].includes('<img'));
 await req('teacher',render,'POST',{sections:[]},400);
 assert.equal((await req('teacher',w)).collections[0].can_manage,true);
 const lesson=await req('teacher',w,'POST',{kind:'lesson',title:'Java lesson',instructions:'two hours',source_ids:[video]});
 assert.ok(lesson.body.includes('教学草稿'));assert.equal(lesson.context.sources[0].id,video);
 assert.ok(calls[0].messages[1].content.includes('Java teaching source'));
 for(const protocol of ['chat_completions','responses']){
  await req('admin','/admin/ai-settings','PATCH',{protocol,reasoning_style:'deepseek'});
  for(const [strength,providerEffort] of [['off','none'],['low','low'],['high','high'],['xhigh','max']]){
   const result=await req('admin','/admin/ai-test','POST',{reasoning_effort:strength});
   const call=calls.at(-1);
   assert.equal(call.endpoint,protocol==='responses'?'/v1/responses':'/v1/chat/completions');
   assert.equal(call.reasoning?.effort??call.reasoning_effort,providerEffort);
   assert.equal(result.reasoning,strength==='off'?'':'REASONING_FIXTURE');
  }
  const reasoned=await req('teacher',w,'POST',{kind:'lesson',title:'Reasoned lesson',reasoning_effort:'high'});
  assert.equal(reasoned.context.reasoning,'REASONING_FIXTURE');
  assert.ok(reasoned.body.includes('教学草稿')&&!reasoned.body.includes('REASONING_FIXTURE'));
  await req('teacher',w+'/'+reasoned.id,'DELETE',{version:reasoned.version});
 }
 await req('admin','/admin/ai-settings','PATCH',{protocol:'chat_completions',reasoning_style:'auto'});
 await req('outsider','/classes/'+otherClass+'/teaching-drafts/'+lesson.id,'GET',undefined,404);
 const unsafe=await req('teacher',w+'/'+lesson.id,'PATCH',{version:lesson.version,title:'Invalid picture',body:'![Remote](https://example.test/img.png)'});
 await req('teacher',w+'/'+lesson.id+'/apply','POST',{version:unsafe.version,collection_id:collection,confirmed:true},400);
 const updated=await req('teacher',w+'/'+lesson.id,'PATCH',{version:unsafe.version,title:'Edited lesson',body:'## Teacher reviewed'});
 assert.equal(updated.version,lesson.version+2);
 await req('teacher',w+'/'+lesson.id,'PATCH',{version:lesson.version,title:'Stale',body:'x'},409);
 await req('teacher',w+'/'+lesson.id+'/apply','POST',{version:updated.version,collection_id:collection,confirmed:false},400);
 sql("UPDATE items SET position=2147483647 WHERE id='"+video+"'");
 await req('teacher',w+'/'+lesson.id+'/apply','POST',{version:updated.version,collection_id:collection,confirmed:true,chapter:'Week 1'},400);
 assert.equal(sql("SELECT applied IS NULL FROM teaching_drafts WHERE id='"+lesson.id+"'"),'t');
 sql("UPDATE items SET position=1 WHERE id='"+video+"'");
 const applied=await req('teacher',w+'/'+lesson.id+'/apply','POST',{version:updated.version,collection_id:collection,confirmed:true,chapter:'Week 1'});
 assert.equal(applied.applied.kind,'content');
 assert.equal(sql("SELECT body_markdown FROM items WHERE id='"+applied.applied.id+"'"),'## Teacher reviewed');
 await req('teacher',w+'/'+lesson.id+'/apply','POST',{version:updated.version,collection_id:collection,confirmed:true},409);
 const draft=await req('teacher',w,'POST',{kind:'questions',title:'Java quiz'});
 assert.equal(JSON.parse(draft.body).questions.length,3);
 await req('teacher',w+'/'+draft.id,'PATCH',{version:draft.version,title:'Invalid',body:'{"questions":[]}'},400);
 const imported=await req('teacher',w+'/'+draft.id+'/apply','POST',{version:draft.version,confirmed:true});
 assert.equal(imported.applied.ids.length,3);assert.equal((await req('teacher','/classes/'+classId+'/questions')).items.length,3);
 for(const kind of ['slides','activity']){
  const d=await req('teacher',w,'POST',{kind,title:kind});
  assert.ok(d.body);await req('teacher',w+'/'+d.id,'DELETE',{version:d.version});
 }
 const report=await req('teacher',w,'POST',{kind:'report',title:'Report',from:'2026-01-01',until:'2026-12-31'});
 assert.equal(report.context.report.statistics.students,1);assert.equal(report.context.report.statistics.mean_score_percent,null);
 assert.ok(!calls.at(-1).messages[1].content.includes(student));
 await req('teacher',w+'/'+report.id+'/apply','POST',{version:report.version,collection_id:collection,confirmed:true},400);
 const initial=await req('teacher',c);
 assert.equal(initial.profile.version,0);assert.equal(initial.metrics.find(x=>x.key==='video').actual,180);
 const profile=await req('teacher',c,'PATCH',{credits:1,strict:false,version:0,records:[{kind:'knowledge',title:'Java',level:'master',reference:'Week 1',resource_ids:[video]}]});
 assert.equal(profile.metrics.find(x=>x.key==='knowledge').target,50);
 assert.equal(profile.metrics.find(x=>x.key==='video').met,true);
 assert.equal(profile.knowledge[0].question_count,3);assert.equal(profile.knowledge[0].resource_count,1);
 const extra=[...profile.profile.records,{kind:'training',title:'Training',reference:'Certificate',member_id:teacher,hours:4,outcome:'Passed'},{kind:'training',title:'Second training',reference:'Certificate 2',member_id:teacher,hours:8,outcome:'Passed'},{kind:'resource_task',title:'Resource assignment',reference:'Assignment',member_id:teacher},{kind:'application_case',title:'Case',reference:'Case link',characters:2000,video_minutes:3},{kind:'teaching_phase',title:'Learning',phase:'learn',reference:'Activity'},{kind:'warning_policy',title:'Warning',reference:'Rule',threshold:'Below 60',response_hours:24},{kind:'digital_video',title:'Digital teacher',reference:'Label',resource_ids:[video]}];
 const strict=await req('teacher',c,'PATCH',{credits:2,strict:true,version:profile.profile.version,records:extra});
 assert.equal(strict.metrics.find(x=>x.key==='training').actual,1);
 assert.equal(strict.metrics.find(x=>x.key==='resource_tasks').actual,1);
 assert.equal(strict.metrics.find(x=>x.key==='application_standard').met,true);
 assert.equal(strict.metrics.find(x=>x.key==='teaching_phases').actual,1);
 assert.equal(strict.metrics.find(x=>x.key==='warning_policy').met,true);
 assert.equal(strict.metrics.find(x=>x.key==='assessment_coverage').actual,0);
 assert.equal(strict.digital_video_count,1);
 await req('teacher',c,'PATCH',{credits:2,strict:true,version:strict.profile.version,records:[{kind:'knowledge',title:'Foreign',resource_ids:[randomUUID()]}]},400);
 assert.equal(strict.metrics.find(x=>x.key==='knowledge').target,160);
 sql("DELETE FROM class_collections WHERE class_id='"+classId+"' AND collection_id='"+collection+"'");
 const stale=await req('teacher',c,'PATCH',{credits:2,strict:true,version:strict.profile.version,records:strict.profile.records});
 assert.equal(stale.knowledge[0].resource_count,0);
 assert.equal(stale.digital_video_count,0);
 assert.equal(stale.metrics.find(x=>x.key==='video').actual,0);
 sql("INSERT INTO class_collections(class_id,collection_id) VALUES ('"+classId+"','"+collection+"')");
 assert.equal((await req('teacher',c)).knowledge[0].resource_count,1);
 await req('teacher',c,'PATCH',{credits:2,strict:true,version:profile.profile.version,records:[]},409);
 assert.ok((await req('admin','/admin/overview')).counts.users>=4);
 const directory=await req('admin','/admin/directory?search=teaching-teacher-'+suffix+'&filter=teacher');
 assert.equal(directory.total,1);assert.equal(directory.items[0].sessions,1);
 assert.ok((await req('admin','/admin/classrooms?search='+suffix)).total>=2);
 assert.equal((await req('admin','/admin/jobs?search='+job+'&filter=failed')).total,1);
 await req('admin','/jobs/'+job+'/retry','POST',{});
 await req('admin','/jobs/'+job+'/cancel','POST',{});
 assert.equal((await req('admin','/jobs/'+job)).status,'cancelled');
 assert.ok((await req('admin','/admin/audit?search=job_cancelled')).total>=1);
 assert.ok((await req('admin','/admin/audit?search=job_retried')).total>=1);
 assert.equal((await req('admin','/classes/'+classId+'/settings','PATCH',{name:'Teaching '+suffix,description:'Updated',archived:true})).archived,true);
 assert.ok((await req('admin','/admin/audit?search=class_settings_updated')).total>=1);
 await req('admin','/admin/users','POST',{user_id:outsider,role:'student'});
 assert.ok((await req('admin','/admin/audit?search=admin_role_updated')).total>=1);
 await req('admin','/admin/ai-test','POST',{});
 assert.equal((await req('admin','/admin/users/'+outsider+'/revoke-sessions','POST',{})).revoked,1);
 await req('outsider','/me','GET',undefined,401);
 console.log('Teaching workspace, construction metrics and administration integration passed.');
}finally{
 if(proc){proc.kill();await Promise.race([new Promise(resolve=>proc.once('exit',resolve)),delay(2000)]);}
 await new Promise(resolve=>model.close(resolve));
 // Isolated CI database. Remove only this test's records.
 try{sql("DELETE FROM system_settings WHERE updated_by=\'"+admin+"\'; DELETE FROM audit_log WHERE actor_id IN ('"+admin+"','"+teacher+"') OR class_id IN ('"+classId+"','"+otherClass+"'); DELETE FROM jobs WHERE id='"+job+"'; DELETE FROM question_bank WHERE class_id='"+classId+"'; DELETE FROM members WHERE class_id IN ('"+classId+"','"+otherClass+"'); DELETE FROM class_collections WHERE class_id='"+classId+"'; DELETE FROM item_revisions WHERE item_id IN (SELECT id FROM items WHERE collection_id='"+collection+"'); DELETE FROM items WHERE collection_id='"+collection+"'; DELETE FROM collections WHERE id='"+collection+"'; DELETE FROM assets WHERE id='"+asset+"'; DELETE FROM classes WHERE id IN ('"+classId+"','"+otherClass+"'); DELETE FROM sessions WHERE user_id IN ('"+teacher+"','"+student+"','"+outsider+"','"+admin+"'); DELETE FROM users WHERE id IN ('"+teacher+"','"+student+"','"+outsider+"','"+admin+"');");}catch(e){console.error('Fixture cleanup:',e.message);}
 rmSync(storage,{recursive:true,force:true});
}
