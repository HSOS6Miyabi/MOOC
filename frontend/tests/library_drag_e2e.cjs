'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-library-ui-'));
 const editorId=String.fromCharCode(0)+'test-editor';
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react(),{name:'test-editor',enforce:'pre',resolveId(id){if(id==='../components/MarkdownEditor')return editorId;},load(id){if(id===editorId)return 'export default function Editor(){return null;}';}}],
  optimizeDeps:{entries:['tests/library_drag_mock.html']},server:{host:'127.0.0.1',port:5198,strictPort:true}});
 let browser;
 const collection={id:'collection-1',name:'测试课程集',description:'课程资料',kind:'course',published:false,owner_id:'owner-1'};
 const items=['a','b','c'].map((id,i)=>({id,title:'课程 '+id,kind:'content',description:'',body_markdown:'',body_html:'',asset_id:null,subtitle_asset_id:null,revision:1,content_revision:1,position:i,chapter:'',reading_seconds:60,completion_ratio:0.9}));
 const reorders=[],uploads=[],errors=[];
 try{
  await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM||undefined});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
   const getItem=Storage.prototype.getItem;
   Storage.prototype.getItem=function(key){if(key==='smartcourse-upload-v2')throw new Error('Storage unavailable');return getItem.call(this,key);};
  });
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),url=new URL(req.url()),method=req.method(),p=url.pathname;
   if(method==='GET'&&p==='/api/v1/collections')return route.fulfill({json:{items:[collection]}});
   if(method==='GET'&&p==='/api/v1/collections/collection-1/items')return route.fulfill({json:{items}});
   if(method==='GET'&&p==='/api/v1/collections/collection-1/collaborators')return route.fulfill({json:{items:[]}});
   if(method==='GET'&&p==='/api/v1/me')return route.fulfill({json:{user:{id:'owner-1',platform_role:'teacher'}}});
   if(method==='GET'&&p==='/api/v1/academic-catalog')return route.fulfill({json:{organizations:[],periods:[]}});
   if(method==='GET'&&p==='/api/v1/classes/class-1/features')return route.fulfill({json:{modules:[]}});
   if(method==='PATCH'&&/^\/api\/v1\/collections\/collection-1\/items\/[abc]$/.test(p)){
    const body=req.postDataJSON();reorders.push({path:p,body});
    const byId=new Map(items.map(item=>[item.id,item]));
    if(body.ordered_ids){const ordered=body.ordered_ids.map(id=>byId.get(id));items.splice(0,items.length,...ordered);}
    return route.fulfill({json:{ok:true}});
   }
   if(method==='POST'&&p==='/api/v1/storage/uploads')return route.fulfill({json:{mode:'proxy'}});
   if(method==='POST'&&p==='/api/v1/assets'){
    uploads.push(req.postDataBuffer().toString());
    return route.fulfill({json:{id:'asset-1',name:'dropped.txt',url:'/api/v1/assets/asset-1',media_type:'text/plain',state:'ready',size:12,metadata:{}}});
   }
   if(method==='GET'&&p==='/api/v1/assets/asset-1/metadata')return route.fulfill({json:{id:'asset-1',name:'dropped.txt',url:'/api/v1/assets/asset-1',media_type:'text/plain',state:'ready',size:12,metadata:{}}});
   errors.push('Unexpected API request '+method+' '+p);return route.fulfill({status:404,json:{error:'Unexpected request'}});
  });
  await page.goto('http://127.0.0.1:5198/tests/library_drag_mock.html');
  const rows=page.locator('.content-row[draggable="true"]');
  await rows.nth(2).waitFor();
  await rows.nth(0).dragTo(rows.nth(2),{targetPosition:{x:12,y:30}});
  await page.waitForFunction(()=>[...document.querySelectorAll('.content-row h3')].map(e=>e.textContent).join(',')!=='课程 a,课程 b,课程 c');
  assert.equal(reorders.length,1);
  assert.deepEqual(reorders[0],{path:'/api/v1/collections/collection-1/items/a',body:{ordered_ids:['b','c','a'],expected_ids:['a','b','c']}});
  await page.getByRole('button',{name:'添加内容',exact:true}).click();
  await page.getByRole('button',{name:'添加文档',exact:true}).click();
  const upload=page.locator('.upload-box').filter({hasText:'上传文档'});
  await upload.waitFor();
  const transfer=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['dropped file'],'dropped.txt',{type:'text/plain'}));return data;});
  await upload.dispatchEvent('dragenter',{dataTransfer:transfer});
  await upload.dispatchEvent('dragover',{dataTransfer:transfer});
  await upload.dispatchEvent('drop',{dataTransfer:transfer});
  await page.getByText('dropped.txt',{exact:true}).waitFor();
  assert.equal(uploads.length,1);assert(uploads[0].includes('filename="dropped.txt"'));assert(uploads[0].includes('dropped file'));
  await page.goto('http://127.0.0.1:5198/tests/library_drag_mock.html?settings');
  const panels=page.locator('.class-settings-panels > .panel');
  await panels.nth(2).waitFor();assert.equal(await panels.count(),3);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900});
   const layout=await page.locator('.class-settings-panels').evaluate(container=>{
    const boxes=[...container.querySelectorAll(':scope > .panel')].map(panel=>panel.getBoundingClientRect());
    return {gaps:boxes.slice(1).map((box,i)=>box.top-boxes[i].bottom),width:document.documentElement.scrollWidth};
   });
   assert.deepEqual(layout.gaps,[16,16]);assert(layout.width<=width+1,'Settings fit viewport');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS library row reordering, file drop upload and settings panel spacing');
 }finally{if(browser)await browser.close();await server.close();}
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
