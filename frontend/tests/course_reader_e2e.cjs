// Start Vite locally; set SMARTCOURSE_PLAYWRIGHT_PACKAGE and optional executable.
// Authorization responses are synthetic. Editing, file navigation, document
// rendering, media playback, and browser storage use the real application.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {fixtureHttpOrigin}=require('./fixture-loopback.cjs');
const origin=fixtureHttpOrigin(process.env.SMARTCOURSE_READER_ORIGIN||'http://127.0.0.1:5279','SMARTCOURSE_READER_ORIGIN');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const recording=process.env.SMARTCOURSE_READER_VIDEO;
const video=recording?fs.readFileSync(recording):null;
const ids={video:'f9a9dfd0-a001-4000-8000-000000000001',pdf:'f9a9dfd0-a001-4000-8000-000000000002',
 noPreview:'f9a9dfd0-a001-4000-8000-000000000003'};
const lesson=(id,title,blocks)=>({id,title,description:'',kind:'content',chapter:'实验预习',asset_id:null,subtitle_asset_id:null,position:1,
 revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9,body_markdown:'旧正文',body_html:'<p>LEGACY_ONLY</p>',blocks});
const source=(content,name='Main.java',language)=>({name,content,...(language?{language}:{})});
const firstCode={id:'code-one',kind:'code',title:'混合语言练习',language:'java',entrypoint:'Main.java',files:[
 source('class PublishedOne {}'), source('print("START_PY")','helper.py','python'),source('PLAIN_LESSON','notes.txt','text')]};
const secondCode={id:'code-two',kind:'code',title:'第二个代码块',files:[source('class PublishedTwo {}')]};
const ordered=[
 {id:'body',kind:'markdown',title:'课程正文',markdown:'阅读 **BLOCK_INTRO**\n\n<script>DO_NOT_RENDER()</script>'},
 {id:'video',kind:'video',title:'课程录屏',asset_id:ids.video},
 {id:'doc',kind:'document',title:'参考 PDF',asset_id:ids.pdf},
 firstCode,
 {id:'external',kind:'video',title:'自学链接',url:'https://example.com/lessons/intro'},
 {id:'unrenderable',kind:'document',title:'未转换文档',asset_id:ids.noPreview},
 secondCode,
];
const readMarker=JSON.stringify.bind(JSON);

function tinyPdf(){
 let content='%PDF-1.4\n';const offsets=[];
 const stream='BT /F1 18 Tf 24 75 Td (Published fixture) Tj ET';
 ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`].forEach((value,index)=>{
  offsets.push(content.length);content+=`${index+1} 0 obj\n${value}\nendobj\n`;
 });
 const xref=content.length;
 content+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+
  `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 return Buffer.from(content);
}

async function waitText(block,mobile,expression){
 const selector=mobile?'.cm-content':'.view-lines';
 await block.locator(selector).filter({hasText:expression}).waitFor({state:'visible'});
}
async function insertText(page,block,mobile,value){
 const target=block.locator(mobile?'.cm-content':'.desktop-code-editor textarea.inputarea');
 await target.waitFor({state:'attached'});
 if(mobile)await target.tap();else await block.locator('.view-lines').click();
 await page.keyboard.press('Control+End');
 await page.keyboard.insertText(value);
}
async function run(browser,mobile){
 const ctx=await browser.newContext({viewport:{width:mobile?390:1390,height:mobile?829:950},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
 const page=await ctx.newPage(),requests=[],unexpected=[],errors=[];
 let allowed=true,contentRevision=1;
 const finish=(route,json,status=200)=>route.fulfill({status,json,headers:{'cache-control':'no-store'}});
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin){unexpected.push(url.origin+url.pathname);return route.abort();}
  if(!url.pathname.startsWith('/api/'))return route.continue();
  requests.push([request.method(),url.pathname,request.postData()]);
  if(url.pathname==='/api/v1/classes/class-a/features')return finish(route,{modules:[{id:'content',enabled:true}]});
  if(url.pathname==='/api/v1/classes/class-a')return finish(route,{id:'class-a',name:'本地测试教学班',description:'',archived:false,owner_id:'teacher',my_role:'student'});
  if(url.pathname==='/api/v1/classes/class-a/collections')return finish(route,{items:allowed?[{id:'set-a',name:'合成课程集',kind:'course',published:true,allow_download:false,description:'',owner_id:'teacher'},
   {id:'set-files',name:'合成资料集',kind:'resource',published:true,allow_download:false,description:'',owner_id:'teacher'}]:[]});
  if(url.pathname==='/api/v1/collections/set-a/items'){
   assert.equal(url.searchParams.get('class_id'),'class-a');
   const itemId=url.searchParams.get('item_id');
   if(itemId)assert.ok(['one','empty','legacy','extra'].includes(itemId),'narrow recheck selects the open item only');
   if(!allowed)return finish(route,{message:'not authorized'},403);
   const revised=contentRevision===1?ordered:ordered.map(block=>block.id==='code-one'?
    {...block,files:[source('class RevisionTwo {}'),...firstCode.files.slice(1)]}:block);
   const items=[{...lesson('one','第一节课程',revised),content_revision:contentRevision},
    lesson('legacy','旧式课程',null),{...lesson('extra','课程扩展',null),chapter:'章节扩展'},lesson('empty','新版空节',[])];
   return finish(route,{items:itemId?items.filter(item=>item.id===itemId):items});
  }
  if(url.pathname==='/api/v1/collections/set-files/items'){
   assert.equal(url.searchParams.get('class_id'),'class-a');
   return finish(route,{items:[{...lesson('first-note','甲目录材料',null),chapter:'目录甲/第三层/深层'},
    {...lesson('root-note','根目录文件',null),chapter:''},{...lesson('sibling-note','并列资料',null),chapter:'目录乙'}]});
  }
  if(url.pathname==='/api/v1/classes/class-a/progress')return finish(route,{items:[]});
  if(/^\/api\/v1\/classes\/class-a\/items\/(one|legacy|empty|first-note|root-note|sibling-note)\/learning$/.test(url.pathname))
   return finish(route,{completed:false,active_seconds:0,watched_ratio:0,last_position:0});
  const matched=/^\/api\/v1\/assets\/([^/]+)(?:\/(metadata|preview))?$/.exec(url.pathname);
  if(matched){
   const [,id,want]=matched;
   if(!allowed)return finish(route,{},403);
   if(want==='metadata'){
    const media_type=id===ids.video?'video/webm':id===ids.pdf?'application/pdf':'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    return finish(route,{id,media_type,state:'ready',preview_ready:id===ids.pdf,metadata:{codec:id===ids.video?'vp8':''}});
   }
   if(id===ids.pdf&&want==='preview')return route.fulfill({status:200,body:tinyPdf(),contentType:'application/pdf'});
   if(id===ids.video&&!want&&video)return route.fulfill({status:200,body:video,contentType:'video/webm'});
  }
  unexpected.push(request.method()+' '+url.pathname);return finish(route,{},404);
 });
 page.on('pageerror',error=>errors.push(error.message));
 const newLesson=()=>page.getByRole('button',{name:'实验预习 第一节课程'}).click();
 const oldLesson=()=>page.getByRole('button',{name:'实验预习 旧式课程'}).click();
 await page.goto(origin+'/tests/course_reader_fixture.html');
 const open=()=>page.getByRole('button',{name:'合成课程集'}).click();
 const chapters=page.getByRole('navigation',{name:'课程章节'});
 await chapters.getByRole('button',{name:'实验预习 第一节课程'}).waitFor();
 assert.deepEqual(await chapters.getByRole('heading').allTextContents(),['实验预习','章节扩展','实验预习']);
 assert.deepEqual(await chapters.locator('button span').allTextContents(),['第一节课程','旧式课程','课程扩展','新版空节']);
 await newLesson();
 const blocks=page.locator('[data-course-block]');
 await blocks.nth(6).waitFor({state:'attached'});
 assert.deepEqual(await blocks.evaluateAll(nodes=>nodes.map(node=>node.dataset.blockId)),ordered.map(block=>block.id));
 await page.getByText('BLOCK_INTRO',{exact:true}).waitFor();
 assert.equal(await page.getByText('LEGACY_ONLY').count(),0);
 assert.equal(await page.getByText('DO_NOT_RENDER()').count(),0);
 const uploaded=page.getByRole('region',{name:'课程录屏'}).locator('video');
 assert.equal(await uploaded.evaluate(el=>el.tagName),'VIDEO');
 if(video){
  await uploaded.evaluate(async element=>{element.muted=true;await element.play();});
  assert.ok(await uploaded.evaluate(element=>element.videoWidth>0&&element.duration>0),'uploaded synthetic WebM plays');
 }
 await page.getByLabel('第 1 页',{exact:true}).waitFor();
 assert.ok(await page.getByLabel('第 1 页',{exact:true}).evaluate(canvas=>canvas.width>0));
 assert.ok(await page.getByRole('link',{name:'打开外部视频（新标签页）'}).getAttribute('href')==='https://example.com/lessons/intro');
 assert.equal(await page.getByRole('link',{name:/原文件/}).count(),0);
 assert.equal(requests.filter(([,url])=>url.includes(ids.noPreview+'/preview')).length,0);
 await page.getByText(/此 Office 文件尚无可用的 PDF 预览/).waitFor();

 const one=page.locator('[data-block-id="code-one"]'),two=page.locator('[data-block-id="code-two"]');
 const primary=one.getByRole('button',{name:'Main.java',exact:true});
 await primary.scrollIntoViewIfNeeded();
 await waitText(one,mobile,/PublishedOne/);
 const marker=mobile?'MOBILE_LOCAL':'DESKTOP_LOCAL';
 await insertText(page,one,mobile,' // '+marker);
 await waitText(one,mobile,new RegExp(marker));
 const local=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)));
 const key='smartcourse-reader-code:v1:'+readMarker(['reader-a','one',1,'code-one']);
 assert.match(local[key],new RegExp(marker));
 assert.equal(Object.keys(local).filter(k=>k.startsWith('smartcourse-course-draft:')).length,0);
 if(mobile)await one.getByRole('button',{name:'helper.py',exact:true}).tap();else await one.getByRole('button',{name:'helper.py',exact:true}).click();
 await waitText(one,mobile,/START_PY/);
 assert.equal(await one.locator('.shared-code-editor').getAttribute('data-code-language'),'python');
 await one.getByRole('button',{name:'notes.txt',exact:true}).click();
 await waitText(one,mobile,/PLAIN_LESSON/);
 assert.equal(await one.locator('.shared-code-editor').getAttribute('data-code-language'),'plaintext');
 await primary.click();
 await waitText(one,mobile,new RegExp(marker));
 await one.getByRole('button',{name:'新建文件',exact:true}).click();
 const filename=one.getByRole('textbox',{name:'新文件名'});
 await filename.fill('NOTES.TXT');await filename.press('Enter');
 await one.getByRole('alert').filter({hasText:'同名文件'}).waitFor();
 await filename.fill('notes.txt/invalid.py');await filename.press('Enter');
 await one.getByRole('alert').filter({hasText:'同名文件'}).waitFor();
 await filename.fill('nested/addon.py');await filename.press('Enter');
 await one.getByRole('button',{name:'nested/addon.py',exact:true}).waitFor();
 await insertText(page,one,mobile,'print("NEW_DRAFT_FILE")');await waitText(one,mobile,/NEW_DRAFT_FILE/);
 assert.match(await page.evaluate(key=>localStorage.getItem(key),key),/nested\/addon\.py/);
 await two.scrollIntoViewIfNeeded();
 await waitText(two,mobile,/PublishedTwo/);
 assert.equal(await two.getByText(marker,{exact:false}).count(),0);
 assert.equal(await page.getByRole('button',{name:/^(运行|执行)/}).count(),0);
 if(mobile)assert.ok(await page.locator('[data-course-block]').first().evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth+1));

 await oldLesson();await page.getByText('LEGACY_ONLY').waitFor();
 await page.getByRole('button',{name:'实验预习 新版空节'}).click();
 await page.getByText('这一节暂未添加内容。').waitFor();
 assert.equal(await page.getByText('LEGACY_ONLY').count(),0);
 await newLesson();await one.scrollIntoViewIfNeeded();await waitText(one,mobile,new RegExp(marker));
 await page.getByRole('button',{name:'切换测试账号'}).click();
 await chapters.waitFor();await newLesson();await one.scrollIntoViewIfNeeded();await waitText(one,mobile,/PublishedOne/);
 assert.equal(await one.getByText(marker,{exact:false}).count(),0);
 await page.getByRole('button',{name:'切换测试账号'}).click();
 await chapters.waitFor();await newLesson();await one.scrollIntoViewIfNeeded();await waitText(one,mobile,new RegExp(marker));
 contentRevision=2;
 await oldLesson();await newLesson();await one.scrollIntoViewIfNeeded();await waitText(one,mobile,/RevisionTwo/);
 assert.equal(await one.getByText(marker,{exact:false}).count(),0);
 contentRevision=1;
 await oldLesson();await newLesson();await one.scrollIntoViewIfNeeded();await waitText(one,mobile,new RegExp(marker));
 await one.getByRole('button',{name:'恢复原始代码'}).click();
 await page.getByRole('dialog',{name:'恢复原始代码'}).getByRole('button',{name:'恢复原样'}).click();
 await waitText(one,mobile,/PublishedOne/);
 assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null);
 assert.equal(await one.getByRole('button',{name:'nested/addon.py',exact:true}).count(),0);

 // Test the actual resource collection, including directory order, keyboard or touch opening, and breadcrumb.
 await page.getByRole('button',{name:'← 全部集合'}).click();
 await page.getByRole('button',{name:'合成资料集'}).click();
 const dirs=page.getByRole('navigation',{name:'资料目录'});
 await dirs.getByRole('button',{name:'打开目录 目录甲'}).waitFor();
 assert.deepEqual(await dirs.locator('.course-directory-entries button span').allTextContents(),['目录甲','根目录文件','目录乙']);
 const folder=dirs.getByRole('button',{name:'打开目录 目录甲'});
 if(mobile)await folder.tap();else{await folder.focus();await page.keyboard.press('Enter');}
 await dirs.getByRole('button',{name:'打开目录 第三层'}).click();
 await dirs.getByRole('button',{name:'打开目录 深层'}).click();
 await dirs.getByRole('button',{name:'甲目录材料'}).click();
 await page.getByRole('heading',{name:'甲目录材料'}).waitFor();
 await dirs.getByRole('button',{name:'根目录'}).click();
 assert.equal(await page.getByRole('heading',{name:'甲目录材料'}).count(),0);
 await dirs.getByRole('button',{name:'根目录文件'}).waitFor();
 await page.getByRole('button',{name:'← 全部集合'}).click();await open();

 // Actual UI navigation enters a fresh authorization check. Previously seen
 // sources/media cannot reappear if the collection is then removed.
 await oldLesson();allowed=false;await newLesson();
 await page.getByText('课程内容已不可访问。',{exact:true}).waitFor();
 assert.equal(await blocks.count(),0);
 assert.equal(await page.getByRole('heading',{name:'第一节课程'}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Main.java',exact:true}).count(),0);
 assert.ok(!requests.some(([method,url])=>method!=='GET'&&!url.endsWith('/learning')),'reader never writes or starts server execution');
 assert.deepEqual(unexpected,[]);
 assert.deepEqual(errors,[]);
 console.log(`${mobile?'390px touch / CodeMirror':'1390px desktop / Monaco'}: ordered four kinds, PDF, ${video?'WebM playback':'video control (no fixture bytes)'}, multi-file, draft scope/reset, ordered chapters, nested directories and revocation passed`);
 await ctx.close();
}

async function checkImages(browser){
 const ctx=await browser.newContext({serviceWorkers:'block'}),page=await ctx.newPage(),requests=[];
 const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lNo0AAAAASUVORK5CYII=','base64');
 const localAsset=origin+'/api/v1/assets/f9a9dfd0-a001-4000-8000-000000000009';
 const allowedAsset='https://static.example.org/course.png';
 await page.route('**/*',async route=>{
  const req=route.request(),url=req.url();
  if(req.resourceType()==='image'){
   requests.push([url,(await req.allHeaders()).referer]);
   if(url!==localAsset&&url!==allowedAsset)return route.abort();
   return route.fulfill({status:200,contentType:'image/png',body:pixel,headers:{'cross-origin-resource-policy':'cross-origin'}});
  }
  return url.startsWith(origin+'/')?route.continue():route.abort();
 });
 const fixture=origin+'/tests/course_reader_fixture.html?images=';
 await page.goto(fixture+'default');
 await page.getByRole('img',{name:'本地附件'}).waitFor();
 await page.getByText('外链教学图',{exact:true}).waitFor();
 assert.equal(await page.getByRole('img',{name:'外链教学图'}).count(),0);
 assert.equal(requests.filter(([url])=>url===allowedAsset).length,0);
 await page.goto(fixture+'allowed');
 const image=page.getByRole('img',{name:'外链教学图'});
 await image.waitFor();
 assert.equal(await image.getAttribute('referrerpolicy'),'no-referrer');
 await page.waitForFunction(()=>[...document.images].some(item=>item.alt==='外链教学图'&&item.complete&&item.naturalWidth>0));
 assert.ok(requests.some(([url,referer])=>url===allowedAsset&&!referer));
 for(const name of ['拒绝内网图','拒绝 SVG','拒绝明文图']){
  await page.getByText(name,{exact:true}).waitFor();
  assert.equal(await page.getByRole('img',{name}).count(),0);
 }
 assert.ok(requests.every(([url])=>url===allowedAsset||url===localAsset));
 assert.equal(await page.getByRole('link',{name:'教材链接'}).getAttribute('href'),'https://static.example.org/reference');
 console.log('Published Markdown: same-origin image, explicit HTTPS opt-in plus no-referrer, private/HTTP/SVG rejection, and ordinary links passed');
 await ctx.close();
}
async function checkLegacyImageAuthorization(browser){
 const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lNo0AAAAASUVORK5CYII=','base64');
 const managed='/api/v1/assets/f9a9dfd0-a001-4000-8000-000000000009';
 const external='https://static.example.org/course.png';
 const body_html=`<p>旧正文保留</p><img alt="站内图" src="${managed}"><img alt="站外图" src="${external}">`;
 const received={...lesson('legacy-images','旧正文图片',null),body_html};
 for(const [mode,freshKind] of [['unscoped',null],['restricted',null],['qualified','resource'],['qualified','course'],['qualified','denied']]){
  const ctx=await browser.newContext({serviceWorkers:'block'});
  const page=await ctx.newPage(),imageRequests=[];
  let release;const gate=new Promise(resolve=>{release=resolve;});
  try{
   await page.addInitScript(()=>{
    const original=window.fetch;
    window.fixtureFetch=[];
    window.fetch=function(input,init){
     window.fixtureFetch.push([String(input),init?.cache]);
     return original.call(this,input,init);
    };
   });
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.resourceType()==='image'){
     imageRequests.push(req.url());
     if(req.url()!==external&&req.url()!==origin+managed)return route.abort();
     return route.fulfill({contentType:'image/png',headers:{'cross-origin-resource-policy':'cross-origin'},body:pixel});
    }
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/v1/collections/set-a/items'){
     assert.equal(url.searchParams.get('item_id'),'legacy-images');await gate;
     return route.fulfill({json:{items:[received]}});
    }
    if(url.pathname==='/api/v1/classes/class-a/collections'){
     await gate;
     return route.fulfill(freshKind==='denied'?{status:403,json:{message:'synthetic denial'}}:
      {json:{items:[{id:'set-a',kind:freshKind,allow_download:false}]}});
    }
    return route.continue();
   });
   await page.goto(origin+'/tests/course_reader_fixture.html?legacy-images='+mode);
   const image=page.getByRole('img',{name:'站外图'});
   const imageSource=page.locator('img[alt="站外图"][src]');
   if(freshKind){
    await page.getByText('正在检查课程访问权限…',{exact:true}).waitFor();
    await page.waitForFunction(()=>window.fixtureFetch.length===2);
    assert.equal(await imageSource.count(),0);
    assert.equal(imageRequests.includes(external),false);
    assert.deepEqual(await page.evaluate(()=>window.fixtureFetch.map(([,cache])=>cache)),['no-store','no-store']);
   }
   release();
   if(freshKind==='denied')await page.getByText('课程内容已不可访问。',{exact:true}).waitFor();
   else{await page.getByText('旧正文保留',{exact:true}).waitFor();await page.getByRole('img',{name:'站内图'}).waitFor();}
   if(freshKind==='course'){
    await image.waitFor();await page.waitForFunction(()=>[...document.images].some(i=>i.alt==='站外图'&&i.complete&&i.naturalWidth>0));
    assert.equal(await image.getAttribute('referrerpolicy'),'no-referrer');
    assert.equal(imageRequests.filter(url=>url===external).length,1);
   }else{
    assert.equal(await imageSource.count(),0);
    assert.equal(imageRequests.includes(external),false);
   }
   if(!freshKind)assert.deepEqual(await page.evaluate(()=>window.fixtureFetch),[]);
  }finally{release();await ctx.close();}
 }
 console.log('Legacy images: managed-only unscoped/restricted, no pending image, fresh resource denied, fresh course allowed, rejection fails closed.');
}
async function checkReturnCollectionFocus(browser){
 for(const width of [320,390,1440])for(const view of ['single-auto','multi-explicit','owner','integrated','without-focus']){
  if(view==='without-focus'&&width!==390)continue;
  const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
  const teacher=view==='owner',classId='completion-'+view,prefix='/api/v1/classes/'+classId;
  const collection=(id,name,kind='course')=>({id,name,kind,published:true,allow_download:false,description:'',owner_id:'fixture-teacher'});
  const first=collection('focus-first','甲合成课程'),second=collection('focus-second','乙合成课程'),resource=collection('focus-resource','合成资料','resource');
  const resourceItem={id:'focus-resource-item',title:'合并目录中的资料',chapter:'资料目录/单元一',kind:'content',description:'',body_markdown:'合成目录内容'};
  const single=view==='single-auto',integrated=view==='integrated',sets=single?[first,resource]:[first,second,resource],target=single?first:second;
  const reads=[],writes=[],external=[],errors=[];
  try{
   const page=await ctx.newPage();page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname,j=json=>route.fulfill({json});
    if(url.origin!==origin){external.push(url.origin);return route.abort();}
    if(!p.startsWith('/api/'))return route.continue();
    if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{}});}
    if(p===prefix+'/features')return j({modules:[{id:'content',enabled:true}]});
    if(p===prefix)return j({id:classId,name:'隔离课程班',description:'',owner_id:teacher?'reader-a':'fixture-teacher',my_role:teacher?'teacher':'student',archived:false});
    if(p===prefix+'/collections'||p==='/api/v1/collections')return j({items:sets});
    if(p===prefix+'/progress')return j({items:[]});
    const set=sets.find(set=>p==='/api/v1/collections/'+set.id+'/items');
    if(set){assert.equal(url.searchParams.get('class_id'),classId);reads.push(set.id);return j({items:set.kind==='resource'?[resourceItem]:[]});}
    return route.fulfill({status:404,json:{message:'synthetic unused endpoint'}});
   });
   await page.goto(origin+'/tests/course_reader_fixture.html?completion-context='+view);
   const normalEntry=page.locator('.class-card').filter({hasText:target.name}),mergedEntry=page.getByRole('button',{name:'进入课程集 '+target.name,exact:true});
   const entry=integrated?mergedEntry:normalEntry;
   if(integrated)await page.getByRole('button',{name:'整合显示课程集',exact:true}).click();
   if(!single){await entry.waitFor();await entry.focus();await page.keyboard.press('Enter');}
   const back=page.getByRole('button',{name:'← 全部集合',exact:true});
   const contentTab=page.getByRole('tab',{name:'课程与资料',exact:true});
   await back.waitFor();
   if(view==='without-focus'){await contentTab.focus();await back.dispatchEvent('click');}
   else{await back.focus();await page.keyboard.press('Enter');}
   await entry.waitFor();await back.waitFor({state:'detached'});
   if(integrated)for(const set of [first,second])await page.getByRole('region',{name:set.name,exact:true}).getByText('暂无课程章节',{exact:true}).waitFor();
   if(integrated)await page.getByRole('region',{name:resource.name,exact:true}).getByRole('navigation',{name:'资料目录',exact:true}).getByRole('button',{name:'打开目录 资料目录',exact:true}).waitFor();
   const finalTarget=view==='without-focus'?contentTab:entry;
   await page.waitForFunction(el=>document.activeElement===el,await finalTarget.elementHandle());
   const dataCard=page.locator('.class-card').filter({hasText:resource.name});
   if(integrated)assert.equal(await dataCard.count(),0,'integrated resource is shown through its directory region');
   else await dataCard.waitFor();
   if(single){
    const mergeButton=page.getByRole('button',{name:'整合显示课程集',exact:true});
    await mergeButton.waitFor();
    assert.equal(await mergeButton.getAttribute('aria-pressed'),'false','one course and one resource keep the default card view');
    const preferenceKey='smartcourse:merged:reader-a:'+classId;
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),preferenceKey),null,'the new student and class have no stored merged preference');
    await mergeButton.click();
    const mergedResource=page.getByRole('region',{name:resource.name,exact:true});
    const resourceFolder=mergedResource.getByRole('button',{name:'打开目录 资料目录',exact:true});
    await resourceFolder.waitFor();
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),preferenceKey),'true','merged presentation is stored by student and class');
    await mergedResource.getByRole('button',{name:'查看资料集 '+resource.name,exact:true}).click();
    const selectedDirectory=page.getByRole('navigation',{name:'资料目录',exact:true});
    await selectedDirectory.getByRole('button',{name:'打开目录 资料目录',exact:true}).click();
    await selectedDirectory.getByRole('button',{name:'打开目录 单元一',exact:true}).click();
    await selectedDirectory.getByRole('button',{name:'合并目录中的资料',exact:true}).waitFor();
    await page.getByRole('button',{name:'← 全部集合',exact:true}).click();
    await mergedResource.getByRole('navigation',{name:'资料目录',exact:true}).waitFor();
    assert.equal(await mergeButton.getAttribute('aria-pressed'),'true','student return retains the selected merged presentation');
   }
   assert.equal(await page.locator('summary').filter({hasText:'创建课程专属集合'}).count(),teacher?1:0,
    'the collapsed exclusive collection disclosure remains available to classroom managers');
   assert.deepEqual(reads.sort(),integrated?[first.id,first.id,second.id,second.id,second.id,resource.id,resource.id].sort():
    single?[first.id,first.id,first.id,resource.id,resource.id,resource.id].sort():[target.id],
    'focus, auto-open and leaving must not add course reads beyond the existing rendering path');
   assert.deepEqual(writes,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   console.log('PASS classroom return focus',width,view);
  }finally{await ctx.close();}
 }
}

async function checkMergedDisplayThreshold(browser){
 const scenarios=[
  {view:'merge-only-course',collections:[{id:'merge-only-course',name:'唯一合成课程',kind:'course'}],auto:true},
  {view:'merge-resources-only',collections:[{id:'merge-resource-one',name:'合成资料一',kind:'resource'},{id:'merge-resource-two',name:'合成资料二',kind:'resource'}],auto:false},
 ];
 for(const scenario of scenarios){
  const ctx=await browser.newContext({viewport:{width:390,height:820},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await ctx.newPage(),classId='completion-'+scenario.view,prefix='/api/v1/classes/'+classId,errors=[],external=[],writes=[];
  try{
   page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname,j=json=>route.fulfill({json});
    if(url.origin!==origin){external.push(url.origin);return route.abort();}
    if(!p.startsWith('/api/'))return route.continue();
    if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{}});}
    if(p===prefix+'/features')return j({modules:[{id:'content',enabled:true}]});
    if(p===prefix)return j({id:classId,name:'整合阈值合成班',description:'',owner_id:'fixture-teacher',my_role:'student',archived:false});
    if(p===prefix+'/collections')return j({items:scenario.collections});
    if(p==='/api/v1/collections')return j({items:scenario.collections});
    if(scenario.collections.some(collection=>p==='/api/v1/collections/'+collection.id+'/items'))return j({items:[]});
    return route.fulfill({status:404,json:{message:'synthetic unused endpoint'}});
   });
   await page.goto(origin+'/tests/course_reader_fixture.html?completion-context='+scenario.view);
   if(scenario.auto){
    await page.getByRole('button',{name:'← 全部集合',exact:true}).waitFor();
    await page.getByRole('button',{name:'← 全部集合',exact:true}).click();
    await page.locator('.class-card').filter({hasText:scenario.collections[0].name}).waitFor();
   }else{
    await page.locator('.class-card').filter({hasText:scenario.collections[0].name}).waitFor();
   }
   assert.equal(await page.getByRole('button',{name:'整合显示课程集',exact:true}).count(),0,
    'integration stays unavailable without two collections and at least one course');
   assert.deepEqual(writes,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   console.log('PASS merged display threshold',scenario.view);
  }finally{await ctx.close();}
 }
}

async function checkMergedPreference(browser){
 const ctx=await browser.newContext({viewport:{width:390,height:820},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const course={id:'preference-course',name:'偏好合成课程',kind:'course',published:true,allow_download:false,description:'',owner_id:'fixture-teacher'};
 const resource={id:'preference-resource',name:'偏好合成资料',kind:'resource',published:true,allow_download:false,description:'',owner_id:'fixture-teacher'};
 const resourceItem={id:'preference-resource-item',title:'偏好目录资料',chapter:'教学资料/单元一',kind:'content',description:'',body_markdown:'合成目录正文'};
 const sets=[course,resource],errors=[],external=[],writes=[];
 async function pageFor(view){
  const page=await ctx.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname,j=json=>route.fulfill({json});
   if(url.origin!==origin){external.push(url.origin);return route.abort();}
   if(!p.startsWith('/api/'))return route.continue();
   if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{}});}
   const match=/^\/api\/v1\/classes\/([^/]+)(?:\/|$)/.exec(p),classId=match?.[1];
   if(classId&&p==='/api/v1/classes/'+classId+'/features')return j({modules:[{id:'content',enabled:true}]});
   if(classId&&p==='/api/v1/classes/'+classId)return j({id:classId,name:'偏好范围合成班',description:'',owner_id:'fixture-teacher',my_role:'student',archived:false});
   if(classId&&p==='/api/v1/classes/'+classId+'/collections')return j({items:sets});
   if(p==='/api/v1/collections')return j({items:sets});
   const set=sets.find(value=>p==='/api/v1/collections/'+value.id+'/items');
   if(set){assert.match(url.searchParams.get('class_id')??'',/^completion-preference-[ab]$/);return j({items:set.kind==='resource'?[resourceItem]:[]});}
   return route.fulfill({status:404,json:{message:'synthetic unused endpoint'}});
  });
  await page.goto(origin+'/tests/course_reader_fixture.html?completion-context='+view);
  return page;
 }
 async function returnToCollections(page){
  const back=page.getByRole('button',{name:'← 全部集合',exact:true});
  await back.waitFor();await back.focus();await page.keyboard.press('Enter');
 }
 try{
  const first=await pageFor('preference-a'),classA='completion-preference-a';
  await returnToCollections(first);
  const toggleA=first.getByRole('button',{name:'整合显示课程集',exact:true}),keyA='smartcourse:merged:reader-a:'+classA;
  await toggleA.waitFor();
  assert.equal(await toggleA.getAttribute('aria-pressed'),'false','new user and class start with cards');
  assert.equal(await first.evaluate(key=>localStorage.getItem(key),keyA),null);
  await toggleA.click();
  assert.equal(await first.evaluate(key=>localStorage.getItem(key),keyA),'true','the preference key includes the active user and class');
  await first.getByRole('region',{name:resource.name,exact:true}).getByRole('button',{name:'打开目录 教学资料',exact:true}).waitFor();

  await first.getByRole('button',{name:'切换测试账号',exact:true}).click();
  await returnToCollections(first);
  const readerB=first.getByRole('button',{name:'整合显示课程集',exact:true}),keyB='smartcourse:merged:reader-b:'+classA;
  assert.equal(await readerB.getAttribute('aria-pressed'),'false','a second user in the same class starts with cards');
  assert.equal(await first.evaluate(key=>localStorage.getItem(key),keyB),null,'the second user has an independent preference key');

  await first.getByRole('button',{name:'切换测试账号',exact:true}).click();
  await returnToCollections(first);
  assert.equal(await toggleA.getAttribute('aria-pressed'),'true','the original user preference remains available after switching accounts');

  const secondClass=await pageFor('preference-b'),keyOtherClass='smartcourse:merged:reader-a:completion-preference-b';
  await returnToCollections(secondClass);
  const toggleOtherClass=secondClass.getByRole('button',{name:'整合显示课程集',exact:true});
  assert.equal(await toggleOtherClass.getAttribute('aria-pressed'),'false','the same user starts with cards in another class');
  assert.equal(await secondClass.evaluate(key=>localStorage.getItem(key),keyOtherClass),null,'another class has an independent preference key');
  assert.deepEqual(writes,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log('PASS merged display preference is isolated by user and class');
 }finally{await ctx.close();}
}

async function checkCompletionByClassroomRole(browser){
 const ctx=await browser.newContext({viewport:{width:390,height:829},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const sameViewer='reader-a',collection={id:'completion-collection',name:'合成完成课程',kind:'course',published:true,allow_download:false,description:'',owner_id:'teacher'};
 const item={...lesson('completion-item','合成讲义',[{id:'pdf',kind:'document',title:'合成讲义 PDF',asset_id:ids.pdf}]),reading_seconds:8};
 try{
  for(const view of ['owner','staff','learner','student-admin','completed']){
   const page=await ctx.newPage(),classId='completion-'+view,api='/api/v1',prefix=api+'/classes/'+classId;
   const progressReads=[],writes=[],external=[],errors=[];
   const teacher=view==='owner'||view==='staff';
   let completed=view==='completed';
   const old=()=>({completed,active_seconds:8,watched_ratio:0,last_position:0});
   page.on('pageerror',error=>errors.push(error.message));
   try{
    await page.route('**/*',route=>{
     const req=route.request(),url=new URL(req.url());
     if(url.origin!==origin){external.push(url.origin);return route.abort();}
     const p=url.pathname,j=json=>route.fulfill({json});
     if(p===prefix+'/features')return j({modules:[{id:'content',enabled:true}]});
     if(p===prefix)return j({id:classId,name:'合成课堂',description:'',archived:false,
      owner_id:view==='owner'?sameViewer:'fixture-owner',my_role:teacher?'teacher':'student'});
     if(p===prefix+'/collections'||p===api+'/collections')return j({items:[collection]});
     if(p===api+'/collections/'+collection.id+'/items'){
      assert.equal(url.searchParams.get('class_id'),classId);
      return j({items:[item]});
     }
     if(p===api+'/assets/'+ids.pdf+'/metadata')return j({id:ids.pdf,media_type:'application/pdf',state:'ready',preview_ready:true,metadata:{}});
     if(p===api+'/assets/'+ids.pdf+'/preview')return route.fulfill({body:tinyPdf(),contentType:'application/pdf'});
     if(p===prefix+'/progress'){
      progressReads.push(req.method());assert.equal(url.searchParams.get('item_id'),item.id);
      return j({items:[{...old(),item_id:item.id,revision:item.revision}]});
     }
     if(p===prefix+'/items/'+item.id+'/learning'){
      assert.equal(req.method(),'POST');const body=req.postDataJSON();writes.push(body);
      assert.equal(body.revision,item.revision);
      if(body.confirm){assert.equal(completed,false);completed=true;}
      return j(old());
     }
     if(p.startsWith('/api/'))return route.fulfill({status:404,json:{message:'synthetic unused endpoint'}});
     return route.continue();
    });
    await page.goto(origin+'/tests/course_reader_fixture.html?completion-context='+view);
    if(teacher||view==='student-admin')await page.getByRole('button',{name:/合成完成课程/}).click();
    await page.getByRole('navigation',{name:'课程章节'}).getByRole('button',{name:/合成讲义/}).click();
    const doc=page.getByRole('region',{name:'合成讲义 PDF'});
    await doc.getByLabel('第 1 页',{exact:true}).waitFor();
    await doc.locator('canvas').first().waitFor({state:'visible'});
    const button=page.getByRole('button',{name:'确认完成',exact:true});
    if(teacher){
     assert.equal(await button.count(),0,'this classroom teacher preview cannot confirm completion: '+view);
     assert.equal(await page.locator('.learning-status').count(),0);
     await page.getByRole('button',{name:/全部集合/}).click();
     assert.deepEqual(progressReads,[]);
     assert.deepEqual(writes,[]);
    }else if(completed){
     await page.locator('.learning-status').getByText('已完成',{exact:true}).waitFor();
     assert.equal(await button.count(),0);
     assert.equal(writes.filter(w=>w.confirm).length,0);
    }else{
     await button.click();
     await page.locator('.learning-status').getByText('已完成',{exact:true}).waitFor();
     assert.equal(await button.count(),0);
     assert.equal(writes.filter(w=>w.confirm).length,1);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    console.log('PASS classroom completion role',view);
   }finally{await page.close();}
  }
 }finally{await ctx.close();}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM||undefined});
 try{await checkCompletionByClassroomRole(browser);await checkReturnCollectionFocus(browser);await checkMergedDisplayThreshold(browser);await checkMergedPreference(browser);if(process.env.SMARTCOURSE_READER_COMPLETION_ONLY!=='1'){await run(browser,false);await run(browser,true);await checkImages(browser);await checkLegacyImageAuthorization(browser);}}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
