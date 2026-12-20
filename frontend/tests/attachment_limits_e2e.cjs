'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=process.env.SMARTCOURSE_UI_ORIGIN||process.env.PUBLIC_URL||'http://127.0.0.1:5174';
const db=process.env.DATABASE_URL;
const artifacts=process.env.SMARTCOURSE_VISUAL_DIR||'.local/s3-ui';
const classId=randomUUID(),suffix=classId.slice(0,8),className='附件测试教学班 '+suffix;
const users=Object.fromEntries(['teacher','student'].map(role=>[role,randomUUID()]));
const cookies=Object.fromEntries(['teacher','student'].map(role=>[role,randomUUID()]));
const mib=1024*1024;
const filename='课程讨论资料-'+('attachment-'.repeat(12))+'说明.txt';
const png={name:'figure.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwgbGMA0EAEAPdkHevpJ8dsAAAAASUVORK5CYII=','base64')};
const large={name:'too-large.txt',mimeType:'text/plain',buffer:Buffer.alloc(2*mib+1,65)};
const questionFile={name:'question-notes.txt',mimeType:'text/plain',buffer:Buffer.alloc(mib+1,65)};
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8'}).trim();

async function open(browser,role,errors){
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:cookies[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();
 page.setDefaultTimeout(30000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin);
 await page.locator('.class-card').filter({hasText:className}).click();
 return page;
}

async function capture(page,element,name){
 await element.scrollIntoViewIfNeeded();
 await page.screenshot({path:path.join(artifacts,name+'.png'),animations:'disabled'});
 const geometry=await element.evaluate(el=>{
  const root=el.getBoundingClientRect();
  const invalid=[...el.querySelectorAll('input,button,textarea,select,video,.discussion-file,.question-attachment-editor')].filter(node=>{
   const r=node.getBoundingClientRect();
   return r.width>0&&r.height>0&&(r.left<root.left-1||r.right>root.right+1);
  }).map(node=>node.getAttribute('aria-label')||node.textContent||node.tagName);
  for(const card of el.querySelectorAll('.question-attachment-editor .image-list>div')){
   const name=card.querySelector('span').getBoundingClientRect(),remove=card.querySelector('button').getBoundingClientRect();
   if(name.right>remove.left-4||remove.width<32||remove.height<32)invalid.push('question attachment name and remove button');
  }
  for(const name of el.querySelectorAll('.discussion-file span')){
   const height=parseFloat(getComputedStyle(name).lineHeight);
   if(name.getBoundingClientRect().height>height*3+1)invalid.push('discussion attachment name exceeds three lines');
  }
  return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,left:root.left,right:root.right,invalid};
 });
 assert(geometry.documentWidth<=geometry.viewport+1&&geometry.left>=-1&&geometry.right<=geometry.viewport+1&&geometry.invalid.length===0,'Attachment controls fit viewport: '+JSON.stringify(geometry));
 console.log('Attachment UI geometry '+name+' '+JSON.stringify(geometry));
}

async function main(){
 assert(db);
 fs.mkdirSync(artifacts,{recursive:true});
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'attachment-test-'));
 const video=path.join(folder,'discussion-video.webm');
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:size=160x90:rate=12','-t','1','-c:v','libvpx-vp9','-pix_fmt','yuv420p',video]);
 sql(['teacher','student'].map(role=>"INSERT INTO users(id,username,display_name,platform_role) VALUES ('"+users[role]+"','attachment-"+role+"-"+suffix+"','附件测试"+role+"','"+role+"'); INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+cookies[role]+"','"+users[role]+"',now()+interval '1 hour');").join('\n')+
 "INSERT INTO classes(id,owner_id,name) VALUES ('"+classId+"','"+users.teacher+"','"+className+"'); INSERT INTO members(class_id,user_id,role,status) VALUES ('"+classId+"','"+users.teacher+"','teacher','active'),('"+classId+"','"+users.student+"','student','active');");
 const historicId=randomUUID(),historicCommentId=randomUUID(),historicKey='historic-'+historicId+'.webp';
 const historicStorage=process.env.STORAGE_PATH||'storage';
 fs.mkdirSync(historicStorage,{recursive:true});
 const historicFile=path.join(historicStorage,historicKey);
 const pngFile=path.join(folder,'historic.png');
 fs.writeFileSync(pngFile,png.buffer);
 execFileSync('ffmpeg',['-v','error','-y','-i',pngFile,'-frames:v','1','-c:v','libwebp',historicFile]);
 sql("INSERT INTO assets(id,owner_id,name,path,media_type,size,state) VALUES ('"+historicId+"','"+users.student+"','historic.webp','"+historicKey+"','image/webp',"+fs.statSync(historicFile).size+",'ready'); INSERT INTO comments(id,class_id,author_id,body,target_kind) VALUES ('"+historicCommentId+"','"+classId+"','"+users.student+"','历史 WebP 附件 "+suffix+"','class'); INSERT INTO comment_images(comment_id,asset_id,position) VALUES ('"+historicCommentId+"','"+historicId+"',0);");
 const browser=await chromium.launch({headless:true});
 const errors=[];
 let teacher,student;
 try{
  teacher=await open(browser,'teacher',errors);
  await teacher.getByRole('tab',{name:'教学班设置',exact:true}).click();
  const settings=teacher.locator('.panel').filter({has:teacher.getByLabel('归档教学班',{exact:true})});
  const classLimit=settings.getByRole('spinbutton',{name:/单个附件大小限制/});
  await classLimit.fill('2');
  const saved=teacher.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/v1/classes/'+classId+'/settings');
  await settings.getByRole('button',{name:'保存设置',exact:true}).click();
  assert.equal((await saved).status(),200);
  await settings.getByText(/实际限制 2 MiB/).waitFor();
  assert.equal(sql("SELECT attachment_max_mib FROM classes WHERE id='"+classId+"'"),'2');
  await capture(teacher,settings,'attachment-class-desktop');
  await teacher.setViewportSize({width:390,height:844});
  await capture(teacher,settings,'attachment-class-mobile');
  await teacher.setViewportSize({width:1440,height:900});

  student=await open(browser,'student',errors);
  await student.getByRole('tab',{name:'自由讨论',exact:true}).click();
  const discussion=student.locator('.discussion');
  const composer=discussion.locator('.comment-compose');
  await composer.getByText(/每个附件最多 2 MiB/).waitFor();
  const historical=discussion.locator('article.comment').filter({hasText:'历史 WebP 附件 '+suffix});
  await historical.locator('.image-preview img').evaluate(img=>img.decode());
  assert.equal(await historical.locator('.discussion-file').count(),0);
  await capture(student,historical.locator('.comment-content'),'attachment-webp-desktop');
  await student.setViewportSize({width:390,height:844});
  await capture(student,historical.locator('.comment-content'),'attachment-webp-mobile');
  await historical.locator('.image-preview').click();
  await student.locator('img[alt="放大的讨论图片"]').evaluate(img=>img.decode());
  await student.getByRole('button',{name:'关闭图片',exact:true}).click();
  await student.setViewportSize({width:1440,height:900});
  const picker=composer.locator('input[type=file]');
  await picker.setInputFiles(large);
  const rejected=composer.locator('.pending-image').filter({hasText:large.name});
  await rejected.getByText('附件不能超过 2 MiB。',{exact:true}).waitFor();
  assert(await composer.getByRole('button',{name:'等待附件上传',exact:true}).isDisabled());
  await rejected.getByRole('button',{name:'移除'+large.name,exact:true}).click();
  const metadataRoute=/\/api\/v1\/assets\/[^/]+\/metadata$/;
  let uploadedVideo;
  const interruptStatus=async route=>{
   const response=await route.fetch();
   const asset=response.ok()?await response.json():null;
   if(!uploadedVideo&&asset?.name==='discussion-video.webm'){
    uploadedVideo=asset.id;
    await route.fulfill({status:503,json:{error:'暂时无法读取附件状态。'}});
   }else await route.fulfill({response});
  };
  await student.route(metadataRoute,interruptStatus);
  try{
   await picker.setInputFiles([png,{name:filename,mimeType:'text/plain',buffer:Buffer.alloc(512,65)},{name:'discussion-video.webm',mimeType:'video/webm',buffer:fs.readFileSync(video)}]);
   const pendingVideo=composer.locator('.pending-image').filter({hasText:'discussion-video.webm'});
   await pendingVideo.getByRole('button',{name:'重试',exact:true}).click({timeout:120000});
   const attachedVideo=composer.locator('.discussion-video-attachment a');
   await attachedVideo.waitFor({timeout:120000});
   const attachedUrl=await attachedVideo.getAttribute('href');
   assert(attachedUrl,'video attachment must have a source URL');
    const attached=await student.request.get(new URL(attachedUrl+'/metadata',student.url()).href);
   assert.equal(attached.status(),200);
   const optimized=await attached.json();
   if(optimized.id!==uploadedVideo){
    const original=await student.request.get(new URL('/api/v1/assets/'+uploadedVideo+'/metadata',student.url()).href);
    assert.equal(original.status(),200);
    assert.equal(optimized.metadata.source_asset_id,uploadedVideo);
    assert(optimized.size<(await original.json()).size,'compressed video must be smaller than the source');
   }else assert.equal(attachedUrl,'/api/v1/assets/'+uploadedVideo);
  }finally{await student.unroute(metadataRoute,interruptStatus);}
  await composer.locator('img[alt="待发布图片"]').waitFor({timeout:120000});
  await composer.locator('a').filter({hasText:filename}).waitFor({timeout:120000});
  await composer.locator('.pending-image').first().waitFor({state:'detached',timeout:120000});
  await composer.getByLabel('讨论内容').fill('附件格式和大小验证 '+suffix);
  await capture(student,composer,'attachment-discussion-compose-desktop');
  await student.setViewportSize({width:390,height:844});
  await capture(student,composer,'attachment-discussion-compose-mobile');
  const published=student.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/classes/'+classId+'/comments');
  await composer.getByRole('button',{name:'发布讨论',exact:true}).click();
  const response=await published;
  assert.equal(response.status(),200);
  const comment=discussion.locator('article.comment').filter({hasText:'附件格式和大小验证 '+suffix});
  await comment.locator('.image-preview img').evaluate(img=>img.decode());
  await comment.locator('.discussion-video').waitFor();
  await student.waitForFunction(()=>[...document.querySelectorAll('.discussion-video')].some(v=>v.readyState>=1),null,{timeout:30000});
  assert.equal(await comment.locator('.discussion-file').count(),1);
  await capture(student,comment.locator('.comment-content'),'attachment-discussion-published-mobile');
  await student.setViewportSize({width:1440,height:900});
  await capture(student,comment.locator('.comment-content'),'attachment-discussion-published-desktop');

  await teacher.getByRole('tab',{name:'作业与考试',exact:true}).click();
  await teacher.getByRole('button',{name:'创建作业、实验或考试',exact:true}).click();
  await teacher.getByLabel('标题',{exact:true}).fill('附件测试作业 '+suffix);
  const editor=teacher.locator('.question-editor').first();
  await editor.getByLabel('题型',{exact:true}).selectOption('open');
  await editor.locator('input[aria-label="题目"]').fill('说明附件验证过程。');
  const limit=editor.getByRole('spinbutton',{name:/单个附件大小限制/});
  await editor.getByText(/当前每个附件最多 2 MiB/).waitFor();
  await limit.fill('1');
  await editor.getByText(/当前每个附件最多 1 MiB/).waitFor();
  const questionPicker=editor.locator('.question-attachment-editor input[type=file]');
  const isUploadStart=request=>request.method()==='POST'&&['/api/v1/storage/uploads','/api/v1/uploads','/api/v1/assets'].includes(new URL(request.url()).pathname);
  const rejectedUploads=[];
  const recordRejectedUpload=request=>{if(isUploadStart(request))rejectedUploads.push(new URL(request.url()).pathname);};
  teacher.on('request',recordRejectedUpload);
  try{
   await questionPicker.setInputFiles(questionFile);
   await editor.getByText(`${questionFile.name}：附件不能超过 1 MiB。`,{exact:true}).and(editor.getByRole('alert')).waitFor();
   assert.deepEqual(rejectedUploads,[]);
   assert(await questionPicker.isDisabled());
  }finally{teacher.off('request',recordRejectedUpload);}
  await limit.fill('2');
  const start=teacher.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/v1/storage/uploads');
  await editor.getByRole('button',{name:'继续上传剩余附件',exact:true}).click();
  const questionUpload=await start;
  assert(questionUpload.ok());
  assert.equal((await questionUpload.json()).mode,'s3');
  await editor.getByText('附件已上传。',{exact:true}).waitFor({timeout:120000});
  await editor.getByText(questionFile.name,{exact:true}).waitFor();
  await limit.fill('1');
  await editor.getByText('现有附件超过当前限制，请移除并重新上传。',{exact:true}).waitFor();
  await editor.getByRole('button',{name:'移除附件 '+questionFile.name,exact:true}).click();
  await questionPicker.setInputFiles(png);
  await editor.getByText('附件已上传。',{exact:true}).waitFor({timeout:120000});
  await editor.getByText('figure.avif',{exact:true}).waitFor();
  await editor.locator('.question-attachment-editor img').evaluate(img=>img.decode());
  await capture(teacher,editor.locator('.question-attachment-editor'),'attachment-question-desktop');
  await teacher.setViewportSize({width:390,height:844});
  await capture(teacher,editor.locator('.question-attachment-editor'),'attachment-question-mobile');
  await teacher.setViewportSize({width:1440,height:900});
  const savedQuestion=teacher.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/classes/'+classId+'/questions');
  await teacher.getByRole('button',{name:'保存到教学班题库',exact:true}).first().click();
  const qResponse=await savedQuestion;
  assert.equal(qResponse.status(),200);
  const savedSpec=(await qResponse.json()).spec;
  assert.equal(savedSpec.attachment_max_mib,1);
  assert.equal(savedSpec.attachments.length,1);
  assert.equal(savedSpec.attachments[0].media_type,'image/avif');
  assert(savedSpec.attachments[0].size<=mib);
  assert.deepEqual(errors,[]);
  console.log('Attachment UI: teacher settings, inherited and per-question limits, oversized file rejection, actual AVIF and video upload, discussion posting, question persistence and responsive layout passed.');
 }catch(error){
  for(const [name,page] of [['teacher',teacher],['student',student]])if(page)await page.screenshot({path:path.join(artifacts,'attachment-failure-'+name+'.png'),fullPage:true}).catch(()=>{});
  throw error;
 }finally{await browser.close();fs.rmSync(folder,{recursive:true,force:true});}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
