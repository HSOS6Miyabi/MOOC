'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const capture=createCapture('user-avatars');
async function snap(page,name){
 await capture(page,name);
 const geometry=await page.evaluate(()=>{
  const dialog=document.querySelector('dialog[open]');
  const r=dialog?.getBoundingClientRect();
  const overflow=[...document.querySelectorAll('dialog[open] button,dialog[open] input,dialog[open] canvas')].filter(el=>{
   const b=el.getBoundingClientRect();
   return b.width>0&&b.height>0&&(b.left<0||b.right>innerWidth+1);
  }).map(el=>el.getAttribute('aria-label')||el.textContent||el.tagName);
  return {documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,dialog:r?{left:r.left,right:r.right,top:r.top,bottom:r.bottom}:null,overflow};
 });
 assert(geometry.documentWidth<=geometry.viewport+1,'page fits viewport: '+JSON.stringify(geometry));
 assert.deepEqual(geometry.overflow,[],'dialog controls fit viewport');
 if(geometry.dialog)assert(geometry.dialog.left>=0&&geometry.dialog.right<=geometry.viewport+1,'dialog stays within viewport');
 console.log('AVATAR_GEOMETRY '+name+' '+JSON.stringify(geometry));
 const jpeg=await page.screenshot({type:'jpeg',quality:55,scale:'css',animations:'disabled'});
 const thumb=await page.evaluate(async value=>{
  const im=new Image();im.src='data:image/jpeg;base64,'+value;await im.decode();
  const canvas=document.createElement('canvas'),scale=Math.min(1,900/im.width);
  canvas.width=Math.round(im.width*scale);canvas.height=Math.round(im.height*scale);
  canvas.getContext('2d').drawImage(im,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/webp',.64).split(',')[1];
 },jpeg.toString('base64'));
 const parts=thumb.match(/.{1,3500}/g)||[];
 parts.forEach((part,i)=>console.log('AVATAR_IMAGE '+name+' '+i+'/'+parts.length+' '+part));
}
const roles=['admin','teacher','student'];
const users=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const cookies=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const classId=randomUUID(),suffix=classId.slice(0,8);
const names={admin:'头像测试管理员',teacher:'头像测试教师',student:'头像测试学生'};
const className='头像测试教学班 '+suffix;
const username=role=>'avatar-'+role+'-'+suffix+(role==='teacher'?'-long-institution-account-1234567890':'');
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8'}).trim();
let browser;
const errors=[];
async function api(role,path,method='GET',data,expected=200){
 const headers={origin};
 if(role)headers.cookie='smartcourse_session='+cookies[role];
 if(data!==undefined&&!(data instanceof FormData))headers['content-type']='application/json';
 const response=await fetch(origin+'/api/v1'+path,{method,headers,body:data===undefined?undefined:data instanceof FormData?data:JSON.stringify(data)});
 if(response.status!==expected)throw new Error(method+' '+path+': '+response.status+' '+await response.text());
 return response;
}
async function json(...args){return (await api(...args)).json();}
async function open(role,width=1440){
 const context=await browser.newContext({viewport:{width,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:cookies[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(25000);
 page.on('pageerror',error=>errors.push(error.message));
 page.on('dialog',dialog=>void dialog.accept());
 await page.goto(origin);
 await page.locator('.shell').waitFor();
 return {context,page};
}
async function imageFixture(page,width,height){
 return Buffer.from(await page.evaluate(({width,height})=>{
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#f02020';ctx.fillRect(0,0,width/3,height);
  ctx.fillStyle='#22bb44';ctx.fillRect(width/3,0,width/3,height);
  ctx.fillStyle='#2040f0';ctx.fillRect(width*2/3,0,width/3,height);
  return canvas.toDataURL('image/png').split(',')[1];
 },{width,height}),'base64');
}
function form(bytes,name='avatar.avif',type='image/avif'){
 const body=new FormData();body.append('file',new Blob([bytes],{type}),name);return body;
}
async function assertIdentity(page,selector,role){
 const group=page.locator(selector+' .compact-user-identity:visible, '+selector+' .comment-heading:visible').filter({has:page.getByText(username(role),{exact:true})}).first();
 await group.waitFor();
 assert.equal(await group.locator('.identity-name').textContent().then(s=>s.replace(/^负责人 · /,'')),names[role]);
 const geometry=await group.evaluate(node=>{
  const avatar=node.querySelector('.user-avatar')||node.closest('.comment')?.querySelector('.user-avatar');
  const text=node.querySelector('.identity-text'),name=node.querySelector('.identity-name'),account=node.querySelector('.identity-account');
  const a=avatar.getBoundingClientRect(),t=text.getBoundingClientRect(),n=name.getBoundingClientRect(),u=account.getBoundingClientRect();
  const group=node.getBoundingClientRect(),style=getComputedStyle(text),nameStyle=getComputedStyle(name),accountStyle=getComputedStyle(account);
  return {avatarHeight:a.height,textHeight:t.height,groupHeight:group.height,nameBottom:n.bottom,accountTop:u.top,nameFont:parseFloat(nameStyle.fontSize),accountFont:parseFloat(accountStyle.fontSize),nameLine:nameStyle.whiteSpace,accountLine:accountStyle.whiteSpace,textLeft:t.left,avatarRight:a.right,spaced:!!node.closest('.shell>aside .profile,.profile-summary'),nameHeight:n.height,accountHeight:u.height,gap:parseFloat(style.rowGap),padding:parseFloat(style.paddingTop)+parseFloat(style.paddingBottom),nameLineHeight:parseFloat(nameStyle.lineHeight),accountLineHeight:parseFloat(accountStyle.lineHeight),textTop:t.top,textBottom:t.bottom,groupTop:group.top,groupBottom:group.bottom,avatarTop:a.top,avatarBottom:a.bottom};
 });
 if(geometry.spaced){
  assert(geometry.nameLineHeight+0.1>=geometry.nameFont*1.4&&geometry.accountLineHeight+0.1>=geometry.accountFont*1.5,'profile identity has readable line heights: '+JSON.stringify(geometry));
  assert.equal(geometry.gap,4,'profile identity has the configured name-to-account gap');
  assert(Math.abs(geometry.textHeight-(geometry.nameHeight+geometry.accountHeight+geometry.gap+geometry.padding))<=1,'profile identity contains both text lines and spacing: '+JSON.stringify(geometry));
  assert(geometry.groupHeight<=Math.max(geometry.avatarHeight,geometry.textHeight)+1,'profile identity row fits its contents: '+JSON.stringify(geometry));
  assert(geometry.textTop>=geometry.groupTop-1&&geometry.textBottom<=geometry.groupBottom+1&&geometry.avatarTop>=geometry.groupTop-1&&geometry.avatarBottom<=geometry.groupBottom+1,'profile identity keeps text and avatar inside the row');
 }else{
  assert(geometry.textHeight<=geometry.avatarHeight+1,'identity text fits avatar: '+JSON.stringify(geometry));
  assert(geometry.groupHeight<=geometry.avatarHeight+1,'identity row fits avatar: '+JSON.stringify(geometry));
 }
 assert(geometry.nameBottom<=geometry.accountTop+1&&geometry.accountFont<geometry.nameFont,'account is smaller and below name');
 assert(geometry.textLeft>=geometry.avatarRight-1,'identity text stays beside avatar');
 assert.equal(geometry.nameLine,'nowrap');assert.equal(geometry.accountLine,'nowrap');
 console.log('IDENTITY_GEOMETRY '+selector+' '+role+' '+JSON.stringify(geometry));
}
async function loadedAvatar(page,selector,id){
 const image=page.locator(selector+' [data-avatar-id="'+id+'"] img').first();
 await image.scrollIntoViewIfNeeded();
 await image.waitFor();
 await image.evaluate(im=>im.decode());
 assert.equal(await image.evaluate(im=>im.naturalWidth),512);
 assert.equal(await image.evaluate(im=>im.naturalHeight),512);
 return image;
}
async function main(){
 assert(db);
 sql(roles.map(role=>"INSERT INTO users(id,username,display_name,platform_role) VALUES ('"+users[role]+"','"+username(role)+"','"+names[role]+"','"+role+"'); INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+cookies[role]+"','"+users[role]+"',now()+interval '1 hour');").join('\n')+
 "INSERT INTO classes(id,owner_id,name) VALUES ('"+classId+"','"+users.teacher+"','"+className+"'); INSERT INTO members(class_id,user_id,role,status) VALUES ('"+classId+"','"+users.teacher+"','teacher','active'),('"+classId+"','"+users.student+"','student','active');");
 browser=await chromium.launch({headless:true});
 const student=await open('student'),page=student.page;
 const source=await imageFixture(page,1600,800),square=await imageFixture(page,512,512);
 const cropped=await page.evaluate(async()=>{
  const {renderCrop,initialCrop}=await import('/src/lib/avatarCrop.ts');
  const source=document.createElement('canvas');source.width=source.height=2048;
  const ctx=source.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,2048,2048);
  ctx.fillStyle='black';for(let x=0;x<2048;x+=2)ctx.fillRect(x,0,1,2048);
  const image=new Image();image.src=source.toDataURL();await image.decode();
  const output=document.createElement('canvas');output.width=output.height=512;
  renderCrop(image,initialCrop,output);
  return Array.from(output.getContext('2d').getImageData(256,256,1,1).data);
 });
 assert(cropped[0]>70&&cropped[0]<190&&cropped[3]===255,'high-frequency lines downsample to intermediate tones');
 await page.getByRole('button',{name:'个人资料',exact:true}).click();
 await page.getByRole('button',{name:'更换头像',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'裁剪头像',exact:true});
 await dialog.getByLabel('选择头像图片').setInputFiles({name:'portrait.png',mimeType:'image/png',buffer:source});
 await dialog.getByText('portrait.png',{exact:true}).waitFor();
 await dialog.getByText('1600 × 800 像素',{exact:false}).waitFor();
 await dialog.getByRole('slider',{name:/缩放/}).press('End');
 await dialog.getByRole('slider',{name:'水平位置',exact:true}).press('End');
 await page.waitForFunction(()=>{const canvas=document.querySelector('.avatar-crop-stage canvas');if(!canvas)return false;const pixel=canvas.getContext('2d').getImageData(256,256,1,1).data;return pixel[2]>190&&pixel[0]<80;});
 const previousZoom=await dialog.getByRole('slider',{name:/缩放/}).inputValue();
 await dialog.getByLabel('选择头像图片').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('invalid image')});
 await dialog.getByRole('alert').waitFor();
 assert.equal(await dialog.getByRole('slider',{name:/缩放/}).inputValue(),previousZoom,'invalid replacement retains the previous crop');
 assert.ok(await dialog.getByText('portrait.png',{exact:true}).isVisible(),'invalid replacement retains the previous image');
 assert.ok(await dialog.getByRole('button',{name:'保存头像',exact:true}).isEnabled());
 await snap(page,'01-crop-desktop');
 await page.setViewportSize({width:390,height:844});
 assert(await page.evaluate(()=>{const d=document.querySelector('.avatar-editor-modal').getBoundingClientRect();return d.left>=0&&d.right<=innerWidth+1;}),'crop dialog fits mobile viewport');
 await snap(page,'02-crop-mobile');
 await dialog.getByRole('button',{name:'保存头像',exact:true}).click();
 await page.getByText('头像已保存。',{exact:true}).waitFor();
 const id=(await json('student','/me/profile')).avatar_asset_id;
 assert(id);
 assert.equal((await json('student','/me')).user.avatar_asset_id,id);
 await loadedAvatar(page,'.profile-summary',id);
 await assertIdentity(page,'.profile-summary','student');
 await loadedAvatar(page,'.mobile-topbar',id);
 await assertIdentity(page,'.mobile-topbar','student');
 await snap(page,'06-profile-mobile');
 const downloaded=await api('teacher','/avatars/'+id);
 assert.equal(downloaded.headers.get('content-type'),'image/avif');
 const bytes=Buffer.from(await downloaded.arrayBuffer());
 assert.equal(bytes.subarray(4,12).toString(),'ftypavif');
 assert.equal(sql("SELECT media_type||':'||(metadata->>'purpose') FROM assets WHERE id='"+id+"'"),'image/avif:user_avatar');
 assert.equal(sql("SELECT count(*) FROM asset_retention_content_roots WHERE id='"+id+"'"),'1');
 await api(null,'/avatars/'+id,'GET',undefined,401);
 await api('teacher','/assets/'+id+'/metadata','GET',undefined,403);
 await api('student','/admin/users/'+users.teacher+'/profile/avatar','POST',form(square),403);
 await api('student','/me/profile/avatar','POST',form(source),400);
 await api('student','/me/profile/avatar','POST',form(Buffer.from('invalid')),400);
 assert.equal((await json('student','/me/profile')).avatar_asset_id,id);
 const avif=Buffer.from(await page.evaluate(async base64=>{const {compressImage}=await import('/src/lib/mediaCompression.ts');const bytes=Uint8Array.from(atob(base64),v=>v.charCodeAt(0));const file=await compressImage(new File([bytes],'avatar.png',{type:'image/png'}),1024*1024);return Array.from(new Uint8Array(await file.arrayBuffer()));},square.toString('base64')));
 const owner=await json('teacher','/me/profile/avatar','POST',form(avif));
 assert(owner.avatar_asset_id);
 const directory=(await json('student','/classes')).items.find(c=>c.id===classId);
 assert.equal(directory.owner_avatar_asset_id,owner.avatar_asset_id);
 assert.equal(directory.owner_username,username('teacher'));
 const members=(await json('teacher','/classes/'+classId+'/members')).items;
 assert.equal(members.find(m=>m.id===users.student).avatar_asset_id,id);
 await api('student','/classes/'+classId+'/comments','POST',{target_kind:'class',body:'头像展示测试',images:[]},200);
 const comments=(await json('teacher','/classes/'+classId+'/comments')).items;
 assert.equal(comments.find(c=>c.author_id===users.student).author_avatar_asset_id,id);
 assert.equal(comments.find(c=>c.author_id===users.student).author_username,username('student'));
 const teacher=await open('teacher');
 await assertIdentity(teacher.page,'.profile','teacher');
 await assertIdentity(teacher.page,'.class-card','teacher');
 await snap(teacher.page,'12-class-directory-desktop');
 await teacher.page.setViewportSize({width:390,height:844});
 await assertIdentity(teacher.page,'.mobile-topbar','teacher');
 await assertIdentity(teacher.page,'.class-card','teacher');
 await snap(teacher.page,'13-class-directory-mobile');
 await teacher.page.setViewportSize({width:1440,height:900});
 await teacher.page.locator('.class-card').filter({hasText:className}).click();
 await teacher.page.getByRole('tab',{name:'自由讨论',exact:true}).click();
 await loadedAvatar(teacher.page,'.comment-list',id);
 await assertIdentity(teacher.page,'.comment-list','student');
 await snap(teacher.page,'03-discussion');
 await teacher.page.getByRole('tab',{name:'成员与入班',exact:true}).click();
 await loadedAvatar(teacher.page,'.member-table',id);
 await assertIdentity(teacher.page,'.member-table','student');
 await snap(teacher.page,'04-members');
 await teacher.page.getByRole('tab',{name:'学习与成绩统计',exact:true}).click();
 await loadedAvatar(teacher.page,'table[aria-label="学生学习明细"]',id);
 await assertIdentity(teacher.page,'table[aria-label="学生学习明细"]','student');
 await teacher.page.getByRole('tab',{name:'综合成绩册',exact:true}).click();
 await loadedAvatar(teacher.page,'.academic-gradebook',id);
 await assertIdentity(teacher.page,'.academic-gradebook','student');
 await snap(teacher.page,'10-gradebook-desktop');
 await teacher.page.setViewportSize({width:390,height:844});
 await loadedAvatar(teacher.page,'.academic-gradebook',id);
 await assertIdentity(teacher.page,'.academic-gradebook','student');
 await snap(teacher.page,'11-gradebook-mobile');
 const admin=await open('admin');
 await admin.page.getByRole('button',{name:'系统管理',exact:true}).click();
 await admin.page.getByRole('tab',{name:'用户与角色',exact:true}).click();
 await admin.page.getByLabel('搜索',{exact:true}).fill(username('student'));
 await admin.page.getByRole('button',{name:'查询',exact:true}).click();
 await loadedAvatar(admin.page,'.responsive-record-table',id);
 await assertIdentity(admin.page,'.responsive-record-table','student');
 await snap(admin.page,'07-directory-desktop');
 await admin.page.setViewportSize({width:390,height:844});
 await assertIdentity(admin.page,'.responsive-record-table','student');
 await snap(admin.page,'08-directory-mobile');
 await admin.page.setViewportSize({width:1440,height:900});
 await admin.page.getByRole('button',{name:'编辑资料',exact:true}).click();
 await loadedAvatar(admin.page,'.profile-editor',id);
 await assertIdentity(admin.page,'.profile-editor','student');
 await admin.page.getByRole('button',{name:'更换头像',exact:true}).click();
 const adminCrop=admin.page.getByRole('dialog',{name:'裁剪头像',exact:true});
 await adminCrop.getByLabel('选择头像图片').setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:square});
 await adminCrop.getByRole('button',{name:'保存头像',exact:true}).click();
 await admin.page.getByText('头像已保存。',{exact:true}).waitFor();
 const replacement=(await json('student','/me/profile')).avatar_asset_id;
 assert(replacement&&replacement!==id);
 await api('teacher','/avatars/'+id,'GET',undefined,404);
 assert.equal(sql("SELECT count(*) FROM asset_retention_content_roots WHERE id='"+id+"'"),'0');
 await loadedAvatar(admin.page,'.profile-editor',replacement);
 await snap(admin.page,'09-admin-profile');
 await admin.page.getByRole('button',{name:'恢复默认头像',exact:true}).click();
 await admin.page.getByText('已恢复默认头像。',{exact:true}).waitFor();
 assert.equal((await json('student','/me/profile')).avatar_asset_id,null);
 await api('teacher','/avatars/'+replacement,'GET',undefined,404);
 await page.reload();
 await page.locator('.shell').waitFor();
 assert.equal(await page.locator('.mobile-user .user-avatar img').count(),0);
 await snap(page,'05-default-avatar');
 assert.deepEqual(errors,[]);
 console.log('Avatar cropping, image quality, storage, cross-user rendering, permissions, replacement and removal passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
 if(browser)await browser.close();
 if(!db)return;
 const ids=Object.values(users).map(id=>"'"+id+"'").join(',');
 const cls="'"+classId+"'";
 try{sql("BEGIN; DELETE FROM user_notifications WHERE user_id IN ("+ids+") OR class_id="+cls+"; DELETE FROM comments WHERE class_id="+cls+"; DELETE FROM members WHERE class_id="+cls+"; DELETE FROM classes WHERE id="+cls+"; DELETE FROM sessions WHERE user_id IN ("+ids+"); DELETE FROM audit_log WHERE actor_id IN ("+ids+"); UPDATE users SET avatar_asset_id=NULL WHERE id IN ("+ids+"); INSERT INTO storage_deletions(path) SELECT path FROM assets WHERE owner_id IN ("+ids+") ON CONFLICT DO NOTHING; DELETE FROM assets WHERE owner_id IN ("+ids+"); DELETE FROM users WHERE id IN ("+ids+"); COMMIT;");}
 catch(error){console.error(error);process.exitCode=1;}
});
