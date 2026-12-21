'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {deflateRawSync}=require('node:zlib');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const prefix='academic-ui-'+randomUUID().slice(0,8);
const id=Object.fromEntries(['admin','teacher','other','student','pending','collection','item','assessment','exam','question','attempt'].map(k=>[k,randomUUID()]));
const tokens=Object.fromEntries(['admin','teacher','student'].map(k=>[k,randomUUID()]));
const user=role=>prefix+'-'+role;
const className=prefix+' Java 一班',secondName=prefix+' Java 二班',copyName=prefix+' Java 副本';
const collegeName=prefix+' 计算机学院',departmentName=prefix+' 软件工程系',yearName=prefix+' 学年',termName='春季学期';
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'}).trim();
const errors=[];
let browser,source,copy,organization,year,term;

function crc32(bytes){
 let crc=0xffffffff;
 for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return (crc^0xffffffff)>>>0;
}
function zip(entries){
 const local=[],central=[];let offset=0;
 for(const [filename,text] of entries){
  const name=Buffer.from(filename),raw=Buffer.from(text),packed=deflateRawSync(raw),crc=crc32(raw);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(crc,14);h.writeUInt32LE(packed.length,18);h.writeUInt32LE(raw.length,22);h.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(packed.length,20);c.writeUInt32LE(raw.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  local.push(h,name,packed);central.push(c,name);offset+=h.length+name.length+packed.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,directory,end]);
}
function workbook(){
 const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const header=['账号','姓名','学号','角色'];
 const shared=[...header,user('excel-shared'),'Excel 共享字符串学生','000071','学生'];
 const sharedRow=(n,values)=>'<row r="'+n+'">'+values.map((v,i)=>'<c r="'+String.fromCharCode(65+i)+n+'" t="s"><v>'+v+'</v></c>').join('')+'</row>';
 const inlineRow='<row r="3">'+[user('excel-inline'),'Excel 内联字符串学生','000072','学生'].map((v,i)=>'<c r="'+String.fromCharCode(65+i)+'3" t="inlineStr"><is><t>'+v+'</t></is></c>').join('')+'</row>';
 return zip([
  ['xl/workbook.xml','<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="用户" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'],
  ['xl/sharedStrings.xml','<sst xmlns="'+ns+'">'+shared.map(v=>'<si><t>'+v+'</t></si>').join('')+'</sst>'],
  ['xl/worksheets/sheet2.xml','<worksheet xmlns="'+ns+'"><sheetData>'+sharedRow(1,[0,1,2,3])+sharedRow(2,[4,5,6,7])+inlineRow+'</sheetData></worksheet>']
 ]);
}
async function api(role,endpoint,method='GET',body){
 const res=await fetch(origin+'/api/v1'+endpoint,{method,headers:{cookie:'smartcourse_session='+tokens[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const value=await res.json();assert.ok(res.ok,method+' '+endpoint+' '+JSON.stringify(value));return value;
}
async function open(role){
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:tokens[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(25000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/Encountered two children with the same key/.test(m.text()))errors.push(m.text());});
 page.on('dialog',d=>void d.accept());
 await page.goto(origin);await page.locator('.shell').waitFor();
 return {page,context};
}
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const tab=(page,name)=>page.getByRole('tab',{name,exact:true});
const dialog=(page,name)=>page.getByRole('dialog',{name,exact:true});
const row=(page,value)=>page.getByRole('row').filter({hasText:value});
async function waitOption(select,value){await select.locator('option').filter({hasText:value}).first().waitFor({state:'attached'});}
async function capture(page,name,validate=true){
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const layout=await page.evaluate(()=>{
  const dialogs=[...document.querySelectorAll('dialog[open]')].map(el=>{const r=el.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth};});
  return {width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,dialogs};
 });

 const jpg=await page.screenshot({type:'jpeg',quality:80,animations:'disabled'});
 const output=await page.evaluate(async({data,preview})=>{
  const img=new Image();img.src='data:image/jpeg;base64,'+data;await img.decode();
  const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;canvas.getContext('2d').drawImage(img,0,0);
  const full=canvas.toDataURL('image/webp',0.85).split(',')[1];
  let thumb='';
  if(preview){
   const scale=Math.min(1,1060/img.width);canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
   thumb=canvas.toDataURL('image/webp',0.66).split(',')[1];
  }
  return {full,thumb};
 },{data:jpg.toString('base64'),preview:process.env.SMARTCOURSE_VISUAL_PREVIEW==='1'});
 if(process.env.SMARTCOURSE_VISUAL_DIR){
  const directory=path.join(process.env.SMARTCOURSE_VISUAL_DIR,'academic-management');fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(directory,name+'.webp'),Buffer.from(output.full,'base64'));
  fs.writeFileSync(path.join(directory,name+'.json'),JSON.stringify(layout,null,2));
 }
 if(output.thumb){
  const chunks=output.thumb.match(/.{1,5000}/g)||[];
  chunks.forEach((part,i)=>console.log('ACADEMIC_UI_PREVIEW|'+name+'|'+i+'|'+chunks.length+'|'+part));
 }
 if(validate){
 assert.ok(layout.documentWidth<=layout.width+2,name+' document fits viewport: '+JSON.stringify(layout));
 for(const d of layout.dialogs)assert.ok(d.left>=-1&&d.top>=-1&&d.right<=layout.width+1&&d.bottom<=layout.height+1&&d.scrollWidth<=d.clientWidth+2,name+' dialog fits viewport: '+JSON.stringify(d));
  console.log('PASS academic layout '+name+' '+layout.width+'x'+layout.height);
 }
}
async function both(page,name,focus){
 if(focus)await focus.scrollIntoViewIfNeeded();
 await capture(page,name+'-desktop');
 await page.setViewportSize({width:390,height:844});
 if(focus)await focus.scrollIntoViewIfNeeded();
 await capture(page,name+'-mobile');
 await page.setViewportSize({width:1440,height:900});
}
async function addCatalog(page,category,kind,name,parentId,dates){
 await button(page,category==='org'?'添加组织机构':'添加教学周期').click();
 const d=dialog(page,'添加');await d.waitFor();
 await d.getByLabel('类型',{exact:true}).selectOption(kind);
 await d.getByLabel('名称',{exact:true}).fill(name);
 if(parentId){
  const parent=d.locator('select').nth(1);await parent.locator('option[value="'+parentId+'"]').waitFor({state:'attached'});await parent.selectOption(parentId);
 }
 if(dates){await d.getByLabel('开始日期',{exact:true}).fill(dates[0]);await d.getByLabel('结束日期',{exact:true}).fill(dates[1]);}
 await button(d,'保存').click();await d.waitFor({state:'hidden'});
 await page.getByRole('row').filter({hasText:name}).first().waitFor();
 const table=category==='org'?'organization_units':'academic_periods';
 return sql("SELECT id FROM "+table+" WHERE name='"+name+"' AND kind='"+kind+"'"+(parentId?" AND parent_id='"+parentId+"'":""));
}
async function importFile(page,filename,buffer,expected){
 await button(page,'导入用户').click();const d=dialog(page,'批量导入用户');
 const picker=d.locator('.upload-picker'),input=d.getByLabel('选择导入文件');
 assert.equal(await input.getAttribute('accept'),'.xlsx,.csv');
 assert.ok(await input.isHidden(),'native import input is hidden');
 const chooseButton=picker.getByRole('button',{name:'选择文件',exact:true});
 async function openNative(payload){
  await page.bringToFront();await chooseButton.focus();
  await page.waitForFunction(el=>document.hasFocus()&&document.activeElement===el&&!el.disabled,await chooseButton.elementHandle());
  const opened=page.waitForEvent('filechooser');await chooseButton.press('Enter');
  const native=await opened;assert(await native.element().evaluate((el,expected)=>el===expected,await input.elementHandle()),'keyboard opens this import dialog native input');
  await native.setFiles(payload);await page.waitForFunction(el=>el.value==='',await input.elementHandle());
  assert.equal(await input.inputValue(),'','native import selection clears for retry');
 }
 async function choose(payload){
  await openNative(payload);
  await page.waitForFunction(el=>!el.disabled,await chooseButton.elementHandle());
  assert.ok(await chooseButton.evaluate(el=>document.activeElement===el),'keyboard file selection retains usable picker focus');
 }
 if(filename.endsWith('.xlsx')){
  await choose({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic fixture')});
  await d.getByText('请选择 Excel（.xlsx）或 CSV 文件。',{exact:true}).waitFor();
  assert.ok(await button(d,'确认导入').isDisabled(),'invalid file cannot be imported');
  await choose({name:'oversized.csv',mimeType:'text/csv',buffer:Buffer.alloc(8*1024*1024+1)});
  await d.getByText('导入文件不得超过 8 MiB。',{exact:true}).waitFor();
  assert.ok(await button(d,'确认导入').isDisabled(),'oversized file cannot be imported');
 }
 const payload={name:filename,mimeType:filename.endsWith('.xlsx')?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv',buffer};
 await choose(payload);
 await picker.getByText(filename,{exact:true}).waitFor();
 await d.getByText(new RegExp('共 '+expected+' 条记录')).waitFor();
 if(filename.endsWith('.csv')){
  await openNative([]);
  await d.getByText(new RegExp('共 '+expected+' 条记录')).waitFor();
  await choose(payload);
  await d.getByText(new RegExp('共 '+expected+' 条记录')).waitFor();
  // Hold only this synthetic read while moving keyboard focus within the dialog.
  await page.evaluate(name=>{const original=File.prototype.arrayBuffer;File.prototype.arrayBuffer=async function(){if(this.name===name){File.prototype.arrayBuffer=original;await new Promise(resolve=>{window.releaseSyntheticImportRead=resolve;});}return original.call(this);};},filename);
  await openNative(payload);
  await page.waitForFunction(()=>typeof window.releaseSyntheticImportRead==='function');
  assert.ok(await chooseButton.isDisabled(),'picker is disabled during read');
  const other=d.getByLabel('统一所属组织机构');await other.focus();
  await page.evaluate(()=>{window.releaseSyntheticImportRead();delete window.releaseSyntheticImportRead;});
  await page.waitForFunction(el=>!el.disabled,await chooseButton.elementHandle());
  await d.getByText(new RegExp('共 '+expected+' 条记录')).waitFor();
  assert.ok(await other.evaluate(el=>document.activeElement===el),'reading must not steal another control focus');
 }
 await d.getByLabel('统一所属组织机构').locator('option[value="'+organization+'"]').waitFor({state:'attached'});
 await d.getByLabel('统一所属组织机构').selectOption(organization);
 const captureName=filename.endsWith('.xlsx')?'03-excel-import':'04-csv-import';
 await both(page,captureName);
 await page.setViewportSize({width:320,height:720});await picker.scrollIntoViewIfNeeded();
 const rect=await picker.getByRole('button',{name:'选择文件',exact:true}).boundingBox();
 assert.ok(rect&&rect.width>=44&&rect.height>=44,'import picker touch target');
 await capture(page,captureName+'-narrow');
 await page.setViewportSize({width:1440,height:900});
 await button(d,'确认导入').click();await d.waitFor({state:'hidden'});
}
async function adminFlow(page){
 await button(page,'系统管理').click();
 await tab(page,'组织机构与教学周期').click();
 const college=await addCatalog(page,'org','college',collegeName);
 organization=await addCatalog(page,'org','department',departmentName,college);
 await both(page,'01-organization');
 await button(page,'学年与学期').click();
 year=await addCatalog(page,'period','year',yearName,null,['2096-01-01','2096-12-31']);
 term=await addCatalog(page,'period','term',termName,year,['2096-01-01','2096-06-30']);
 await both(page,'02-period');
 await tab(page,'用户与角色').click();
 await importFile(page,'students.xlsx',workbook(),2);
 assert.equal(sql("SELECT student_no FROM users WHERE username='"+user('excel-shared')+"'"),'000071');
 assert.equal(sql("SELECT student_no FROM users WHERE username='"+user('excel-inline')+"'"),'000072');
 const lines=Array.from({length:52},(_,i)=>[user('row-'+String(i).padStart(2,'0')),'批量学生 '+String(i).padStart(2,'0'),'000'+String(i).padStart(2,'0'),'学生'].join(','));
 await importFile(page,'students.csv',Buffer.from('\ufeff账号,姓名,学号,角色\r\n'+lines.join('\r\n')),52);
 await page.getByLabel('搜索',{exact:true}).fill(prefix+'-row-');await button(page,'查询').click();
 await page.getByLabel('选择 批量学生 00',{exact:true}).check();
 await button(page,'下一页').click();
 await page.getByLabel('选择 批量学生 51',{exact:true}).check();
 await page.getByText(/已选 2 个用户/).waitFor();
 await both(page,'05-user-directory');
 await button(page,'批量修改').click();const bulk=dialog(page,'批量修改用户');
 await bulk.getByLabel('系统角色',{exact:true}).selectOption('admin');
 await bulk.getByLabel('已核实以上账号及变更内容').check();
 assert.ok(await button(bulk,'保存').isDisabled(),'administrator grant requires explicit phrase');
 await bulk.getByLabel('系统角色',{exact:true}).selectOption('teacher');
 await bulk.getByLabel('账号状态',{exact:true}).selectOption('disabled');
 await bulk.getByLabel('已核实以上账号及变更内容').check();
 await both(page,'06-user-bulk');
 await button(bulk,'保存').click();await bulk.waitFor({state:'hidden'});
 assert.equal(sql("SELECT count(*) FROM users WHERE username IN ('"+user('row-00')+"','"+user('row-51')+"') AND platform_role='teacher' AND NOT enabled"),'2');
 await tab(page,'教学班管理').click();
 await button(page,'批量创建教学班').click();const classes=dialog(page,'批量创建教学班');
 await classes.getByLabel('教学班名称（每行一个）',{exact:true}).fill(className+'\n'+secondName);
 await classes.getByLabel('负责人账号（留空为当前账号）').fill(user('teacher'));
 await classes.getByLabel('所属组织机构',{exact:true}).locator('option[value="'+organization+'"]').waitFor({state:'attached'});
 await classes.getByLabel('所属组织机构',{exact:true}).selectOption(organization);
 await classes.getByLabel('学期',{exact:true}).selectOption(term);
 await classes.getByLabel('统一教学班介绍').fill('面向新学期的 Java 程序设计课程。');
 await both(page,'07-class-bulk');
 await button(classes,'创建教学班').click();await classes.waitFor({state:'hidden'});
 source=sql("SELECT id FROM classes WHERE name='"+className+"'");
 assert.ok(source);
 assert.equal(sql("SELECT count(*) FROM classes WHERE name IN ('"+className+"','"+secondName+"') AND owner_id='"+id.teacher+"' AND period_id='"+term+"'"),'2');
}
async function teacherFlow(page){
 await page.locator('.class-card').filter({hasText:className}).waitFor();
 await page.getByLabel('学期',{exact:true}).selectOption(term);
 await both(page,'08-class-directory');
 await page.setViewportSize({width:390,height:844});
 const heading=await page.locator('.page-heading h1').boundingBox(),actions=await page.locator('.class-directory-actions').boundingBox();
 assert.ok(heading&&actions&&heading.width>=280&&actions.y>=heading.y+heading.height,'mobile class heading and management actions occupy separate rows');
 await page.setViewportSize({width:1440,height:900});
 const featureUrl=origin+'/api/v1/classes/'+source+'/features';
 let releaseFeatures;
 const pendingFeatures=new Promise(resolve=>{releaseFeatures=resolve;});
 await page.route(featureUrl,async route=>{await pendingFeatures;await route.continue();});
 const membersTab=tab(page,'成员与入班'),accounts=page.getByLabel('账号',{exact:true});
 const names=user('student')+'\n'+user('excel-inline');
 try{
  const requested=page.waitForRequest(featureUrl);
  await page.locator('.class-card').filter({hasText:className}).click();
  await requested;
  assert.equal(await membersTab.getAttribute('aria-selected'),'false');
  await membersTab.click();
  await accounts.fill(names);
 }finally{releaseFeatures();}
 await tab(page,'课程与资料').waitFor();
 await page.unroute(featureUrl);
 assert.equal(await membersTab.getAttribute('aria-selected'),'true');
 assert.equal(new URL(page.url()).searchParams.get('tab'),'members');
 assert.equal(await accounts.inputValue(),names);
 await button(page,'添加').click();await row(page,'教务测试学生').waitFor();
 await row(page,'Excel 内联字符串学生').waitFor();
 const staffAccount=page.getByLabel('教学辅助人员账号',{exact:true});
 const staffRole=page.getByLabel('教学辅助角色',{exact:true});
 await staffAccount.fill(user('student'));
 await staffRole.selectOption('representative');
 await button(page,'分配角色').click();
 await button(page,'撤销 教务测试学生 的课代表角色').waitFor();
 await staffAccount.fill(user('pending'));
 await staffRole.selectOption('assistant');
 await button(page,'分配角色').click();
 const revokeRepresentative=button(page,'撤销 教务测试学生 的课代表角色');
 const revokeAssistant=button(page,'撤销 教务待审学生 的助教角色');
 await revokeAssistant.waitFor();
 await revokeRepresentative.waitFor();
 const staffPanel=page.locator('.panel').filter({has:page.getByText('助教与课代表',{exact:true})});
 await staffPanel.waitFor();
 for(const [width,height,device] of [[1440,900,'desktop'],[390,844,'mobile']]){
  await page.setViewportSize({width,height});
  await staffPanel.scrollIntoViewIfNeeded();
  for(const control of [staffAccount,staffRole,button(page,'分配角色'),revokeRepresentative,revokeAssistant]){
   const bounds=await control.boundingBox();
   assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1&&bounds.width>0&&bounds.height>0,'staff management controls fit '+device);
  }
  await capture(page,'09-staff-roles-'+device);
 }
 await page.setViewportSize({width:1440,height:900});
 await revokeRepresentative.click();
 await revokeRepresentative.waitFor({state:'detached'});
 await revokeAssistant.waitFor();
 await revokeAssistant.click();
 await revokeAssistant.waitFor({state:'detached'});
 await api('teacher','/classes/'+source+'/members/bulk','POST',{rows:[{username:user('pending'),status:'pending'},{username:user('excel-shared'),status:'pending'}]});
 await tab(page,'课程与资料').click();await tab(page,'成员与入班').click();
 await row(page,'教务待审学生').waitFor();
 await page.getByLabel('选择 教务待审学生',{exact:true}).check();
 await page.getByLabel('选择 Excel 共享字符串学生',{exact:true}).check();
 await both(page,'09-members',row(page,'Excel 共享字符串学生'));
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.getByLabel('选择所有成员').isVisible());
 const nameCell=row(page,'Excel 共享字符串学生').getByRole('cell',{name:'Excel 共享字符串学生',exact:true});
 assert.ok((await nameCell.boundingBox()).width>=100,'mobile roster names have sufficient width');
 await page.getByRole('cell',{name:'Excel 共享字符串学生',exact:true}).waitFor();
 await page.setViewportSize({width:1440,height:900});
 await button(page,'批量审批').click();
 await row(page,'教务待审学生').getByText('已加入',{exact:true}).waitFor();
 await row(page,'Excel 共享字符串学生').getByText('已加入',{exact:true}).waitFor();
 await page.getByLabel('选择 Excel 共享字符串学生',{exact:true}).check();
 await page.getByLabel('选择 Excel 内联字符串学生',{exact:true}).check();
 await button(page,'批量移除').click();
 await row(page,'Excel 共享字符串学生').getByText('已移除',{exact:true}).waitFor();
 await row(page,'Excel 内联字符串学生').getByText('已移除',{exact:true}).waitFor();
 sql("INSERT INTO collections(id,owner_id,kind,name,published) VALUES('"+id.collection+"','"+id.teacher+"','course','"+prefix+" 共享课程',true); INSERT INTO items(id,collection_id,title,kind,body_markdown) VALUES('"+id.item+"','"+id.collection+"','Java 入门','content','基础知识'); INSERT INTO class_collections(class_id,collection_id) VALUES('"+source+"','"+id.collection+"'); INSERT INTO question_bank(id,class_id,spec) VALUES('"+id.question+"','"+source+"','{\"prompt\":\"Java question\"}'); INSERT INTO assessments(id,class_id,title,mode,questions,published) VALUES('"+id.assessment+"','"+source+"','Java 作业','homework','[{\"id\":\"q\",\"points\":10}]',true),('"+id.exam+"','"+source+"','Java 期末考试','exam','[{\"id\":\"q\",\"points\":20}]',true); INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token) VALUES('"+id.attempt+"','"+id.assessment+"','"+id.student+"','graded','[{\"id\":\"q\",\"points\":10}]',9,now(),now(),'academic-ui');");
 await tab(page,'学习与成绩统计').click();await tab(page,'综合成绩册').click();
 const gradebook=page.getByRole('region',{name:'综合成绩表'});
 await gradebook.getByText('Java 作业',{exact:true}).waitFor();
 await gradebook.getByText('9 / 10',{exact:true}).first().waitFor();
 await gradebook.getByText('未提交',{exact:true}).first().waitFor();
 await gradebook.getByRole('columnheader',{name:'加权综合成绩',exact:true}).waitFor();
 await row(gradebook,'教务测试学生').getByText('90',{exact:true}).waitFor();
 await both(page,'10-gradebook',gradebook);
 await page.setViewportSize({width:390,height:844});
 const studentColumn=row(gradebook,'教务测试学生').locator('td').first();
 const studentName=studentColumn.locator('.user-identity > span:last-child');
 assert.ok((await studentName.boundingBox()).width>=90,'mobile gradebook student identity has readable width');
 const scrollMetrics=await gradebook.evaluate(el=>{
  const cell=el.querySelector('tbody td:first-child');
  el.scrollLeft=0;const left=cell.getBoundingClientRect().left;
  el.scrollLeft=el.scrollWidth-el.clientWidth;
  const scrolled=el.scrollLeft;
  const pinned=cell.getBoundingClientRect().left;
  el.scrollLeft=0;
  return {scrolled,left,pinned,documentWidth:document.documentElement.scrollWidth,viewport:innerWidth};
 });
 assert.ok(scrollMetrics.scrolled>0,'mobile gradebook scrolls within its own table');
 assert.ok(Math.abs(scrollMetrics.left-scrollMetrics.pinned)<2,'student column remains visible while scrolling grades');
 assert.ok(scrollMetrics.documentWidth<=scrollMetrics.viewport,'gradebook does not cause horizontal page overflow');
 await page.setViewportSize({width:1440,height:900});
 await page.getByLabel('活动类型',{exact:true}).selectOption('exam');
 assert.equal(await gradebook.getByText('Java 作业',{exact:true}).count(),0);
 await page.getByLabel('活动类型',{exact:true}).selectOption('');
 const download=page.waitForEvent('download');await button(page,'导出 CSV').click();assert.equal((await download).suggestedFilename(),'综合成绩册.csv');
 await tab(page,'综合成绩').click();
 const gradeFilters=page.locator('.grade-calculation-filters');
 await gradeFilters.getByRole('button',{name:'刷新',exact:true}).waitFor();
 await page.getByRole('region',{name:'综合成绩表'}).waitFor();
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:900});
  const layout=await gradeFilters.evaluate(el=>{
   const input=el.querySelector('input').getBoundingClientRect();
   const [refresh,download]=[...el.querySelectorAll('button')].map(button=>button.getBoundingClientRect());
   return {input:input.toJSON(),refresh:refresh.toJSON(),download:download.toJSON(),width:el.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth>innerWidth+1};
  });
  assert.equal(layout.overflow,false,'grade calculation page overflow at '+width);
  assert.ok(Math.abs(layout.refresh.bottom-layout.download.bottom)<=1,'grade action buttons align at '+width);
  if(width===1440)assert.ok(Math.abs(layout.input.bottom-layout.refresh.bottom)<=2,'desktop grade search and actions align');
  else{
   assert.ok(layout.input.bottom<=layout.refresh.top,'mobile search occupies its own row');
   assert.ok(Math.abs(layout.refresh.width-layout.download.width)<=2,'mobile grade actions have equal widths');
   assert.ok(layout.input.width>=layout.width-2,'mobile grade search spans the filter width');
  }
 }
 await page.setViewportSize({width:1440,height:900});
 await tab(page,'教学班设置').click();
 const academicDisclosure=page.locator('summary').filter({hasText:'教务信息与归属'});
 const saveAcademic=button(page,'保存教学周期及组织机构');
 await academicDisclosure.waitFor();
 assert.equal(await academicDisclosure.locator('..').evaluate(details=>details.open),false,'academic settings start collapsed');
 assert.equal(await saveAcademic.isVisible(),false,'advanced save is hidden until the disclosure opens');
 await academicDisclosure.focus();await page.keyboard.press('Enter');
 await saveAcademic.waitFor();
 assert.equal(await academicDisclosure.locator('..').evaluate(details=>details.open),true,'academic settings open with the keyboard');
 const classOrganization=page.getByLabel('所属组织机构',{exact:true});
 await classOrganization.locator('option[value="'+organization+'"]').waitFor({state:'attached'});
 assert.equal(await classOrganization.inputValue(),organization);
 await classOrganization.selectOption('');
 await saveAcademic.click();
 await page.getByRole('status').filter({hasText:'教学周期及组织机构已保存。'}).waitFor();
 assert.equal(sql("SELECT organization_id IS NULL FROM classes WHERE id='"+source+"'"),'t');
 await classOrganization.selectOption(organization);
 const academicSaved=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/v1/classes/'+source+'/academic');
 await saveAcademic.click();
 assert.ok((await academicSaved).ok(),'academic settings can be saved after being revealed');
 assert.equal(sql("SELECT organization_id FROM classes WHERE id='"+source+"'"),organization);
 await both(page,'11-class-settings');
 await button(page,'复制教学班').click();const duplicate=dialog(page,'复制教学班');
 await duplicate.getByLabel('新教学班名称').fill(copyName);
 await duplicate.getByLabel('新学期').selectOption(term);await both(page,'12-class-copy');
 await button(duplicate,'创建副本').click();await duplicate.waitFor({state:'hidden'});
 copy=sql("SELECT id FROM classes WHERE name='"+copyName+"'");
 assert.ok(copy);assert.equal(sql("SELECT count(*) FROM assessments WHERE class_id='"+copy+"' AND NOT published"),'2');
 assert.equal(sql("SELECT count(*) FROM members WHERE class_id='"+copy+"'"),'1');
 assert.equal(await button(page,'转移所有权').count(),1);
 assert.equal(await button(page,'复制教学班').count(),1);
 await button(page,'转移所有权').click();const transfer=dialog(page,'转移教学班所有权');
 await transfer.getByLabel('新负责人账号').fill(user('other'));await both(page,'13-class-transfer');
 await button(transfer,'确认转移').click();await transfer.waitFor({state:'hidden'});
 await button(page,'移入回收站').waitFor({state:'hidden'});
 assert.equal(sql("SELECT owner_id FROM classes WHERE id='"+source+"'"),id.other);
 await button(page,'返回教学班').click();await page.locator('.class-card').filter({hasText:copyName}).click();
 await tab(page,'教学班设置').click();
 await academicDisclosure.click();
 let releaseDelete;
 const deleteGate=new Promise(resolve=>{releaseDelete=resolve;});
 const deletePath='**/api/v1/classes/'+copy+'/delete';
 await page.route(deletePath,async route=>{await deleteGate;await route.continue();});
 try{
  await Promise.all([page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith('/api/v1/classes/'+copy+'/delete')),button(page,'移入回收站').click()]);
  await button(page,'正在删除…').waitFor();
  assert.equal(await button(page,'复制教学班').isDisabled(),true);
  assert.equal(await page.getByLabel('所属组织机构',{exact:true}).isDisabled(),true);
  await button(page,'回收站').click();
  assert.equal(await button(page,'正在删除…').isVisible(),true,'navigation remains on the classroom while deletion is pending');
 }finally{releaseDelete();}
 await page.locator('.class-card').filter({hasText:className}).waitFor();
 await page.unroute(deletePath);
 await button(page,'回收站').click();
 await page.getByLabel('内容类型',{exact:true}).selectOption('class');
 await row(page,copyName).waitFor();await both(page,'14-recycle');
 await button(page,'恢复 '+copyName).click();await row(page,copyName).waitFor({state:'detached'});
 assert.equal(sql("SELECT deleted_at IS NULL FROM classes WHERE id='"+copy+"'"),'t');
 await button(page,'共享内容库').click();await page.locator('.class-card').filter({hasText:prefix+' 共享课程'}).click();
 await button(page,'集合设置').click();await button(page,'转移所有权').click();const collection=dialog(page,'转移集合所有权');
 await collection.getByLabel('新负责人账号').fill(user('other'));
 await collection.getByLabel('原负责人保留协作教师身份').check();await both(page,'15-collection-transfer');
 await button(collection,'确认转移').click();await collection.waitFor({state:'hidden'});
 assert.equal(sql("SELECT owner_id FROM collections WHERE id='"+id.collection+"'"),id.other);
}
async function main(){
 assert(db);
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES "+['admin','teacher','other','student','pending'].map(role=>"('"+id[role]+"','"+user(role)+"','"+({admin:'教务管理员',teacher:'教务测试教师',other:'教务接任教师',student:'教务测试学生',pending:'教务待审学生'})[role]+"','"+(role==='admin'?'admin':['teacher','other'].includes(role)?'teacher':'student')+"')").join(',')+"; INSERT INTO sessions(token,user_id,expires_at) VALUES "+Object.keys(tokens).map(role=>"('"+tokens[role]+"','"+id[role]+"',now()+interval '1 day')").join(',')+";");
 browser=await chromium.launch({headless:true});
 try{
  const administrator=await open('admin');try{await adminFlow(administrator.page);}catch(error){await capture(administrator.page,'admin-diagnostic',false).catch(()=>{});throw error;}finally{await administrator.context.close();}
  const teacher=await open('teacher');try{await teacherFlow(teacher.page);}catch(error){await capture(teacher.page,'teacher-diagnostic',false).catch(()=>{});throw error;}finally{await teacher.context.close();}
  const student=await open('student');assert.equal(await button(student.page,'系统管理').count(),0);
  await student.page.locator('.class-card').filter({hasText:className}).click();
  await tab(student.page,'学习与成绩统计').click();assert.equal(await tab(student.page,'综合成绩册').count(),0);
  await student.context.close();assert.deepEqual(errors,[]);
  console.log('PASS academic management browser integration');
 }finally{
  await browser.close();
  sql("DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE username LIKE '"+prefix+"%') OR class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%'); DELETE FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%')); DELETE FROM assessments WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%'); DELETE FROM question_bank WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%'); DELETE FROM members WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%'); DELETE FROM class_collections WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '"+prefix+"%'); DELETE FROM classes WHERE name LIKE '"+prefix+"%'; DELETE FROM collaborators WHERE collection_id='"+id.collection+"'; DELETE FROM items WHERE collection_id='"+id.collection+"'; DELETE FROM collections WHERE id='"+id.collection+"'; DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '"+prefix+"%'); DELETE FROM users WHERE username LIKE '"+prefix+"%'; DELETE FROM academic_periods WHERE parent_id IN (SELECT id FROM academic_periods WHERE name='"+yearName+"'); DELETE FROM academic_periods WHERE name='"+yearName+"'; DELETE FROM organization_units WHERE name='"+departmentName+"'; DELETE FROM organization_units WHERE name='"+collegeName+"';");
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
