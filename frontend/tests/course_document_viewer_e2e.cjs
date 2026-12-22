'use strict';
// To test the actual Office path, use LibreOffice: fixtures/course-three-slides.fodp -> .pptx -> .pdf.
// Set SMARTCOURSE_PPT_PREVIEW_PDF to the resulting PDF; other cases need no local converter.

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const previewPath=process.env.SMARTCOURSE_PPT_PREVIEW_PDF;
 const preview=previewPath&&fs.readFileSync(previewPath);
 if(preview)assert.equal(preview.subarray(0,5).toString(),'%PDF-');
 const previewUrl='/api/v1/assets/synthetic-course-ppt/preview';
 let previewReads=0,originalReads=0;
 const mockPreview={name:'synthetic-document-preview',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   const pathname=new URL(req.url,'http://localhost').pathname;
   if(pathname===previewUrl){previewReads++;res.writeHead(preview?200:404,{'content-type':'application/pdf'});res.end(preview||undefined);return;}
   if(pathname==='/api/v1/assets/synthetic-course-ppt'){originalReads++;res.writeHead(404).end();return;}
   next();
  });
 }};
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),plugins:[react(),mockPreview],server:{host:'127.0.0.1',port:0,strictPort:true}});
 const errors=[];
 let browser;
 try{
  await server.listen();
  const url='http://127.0.0.1:'+server.httpServer.address().port+'/tests/course_document_viewer_mock.html';
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  const area=page.getByRole('region',{name:'文档阅读区'});
  const pageInput=page.getByRole('spinbutton',{name:'文档页码'});
  const next=page.getByRole('button',{name:'下一页'});
  const prev=page.getByRole('button',{name:'上一页'});
  const zoom=page.getByRole('combobox',{name:'文档缩放'});
  const fit=page.getByRole('button',{name:'适应宽度',exact:true});
  const less=page.getByRole('button',{name:'缩小文档'});
  const more=page.getByRole('button',{name:'放大文档'});
  const open=page.getByRole('link',{name:'打开原文件'});
  const count=n=>page.waitForFunction(n=>document.querySelector('[data-pdf-page-count]')?.textContent===String(n),n);
  const current=n=>page.waitForFunction(n=>document.querySelector('input[aria-label="文档页码"]')?.value===String(n),n);
  const waitWidth=(expected,tolerance=2)=>page.waitForFunction(([w,t])=>Math.abs(document.querySelector('.pdf-sheet').getBoundingClientRect().width-w)<=t,[expected,tolerance]);
  const width=()=>page.locator('.pdf-sheet').first().evaluate(node=>node.getBoundingClientRect().width);
  const noOverflow=()=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
  const waitInk=n=>page.waitForFunction(n=>{
   const canvas=Array.from(document.querySelectorAll('.pdf-sheet canvas')).find(node=>node.getAttribute('aria-label')==='第 '+n+' 页');
   if(!canvas?.width||!canvas.height)return false;
   const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
   for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>0&&pixels[i]<120)return true;
   return false;
  },n);

  await page.goto(url+'?kind=pdf');
  await count(2);
  await waitInk(1);
  assert.equal(await pageInput.getAttribute('max'),'2');
  assert.equal(await zoom.inputValue(),'fit');
  assert.equal(await fit.getAttribute('aria-pressed'),'true');
  const natural=await width();
  await zoom.selectOption('1'); await waitWidth(natural);
  assert.equal(await prev.isDisabled(),true);
  await next.click(); await current(2); await waitInk(2);
  assert.equal(await next.isDisabled(),true);
  await prev.click(); await current(1);
  await pageInput.fill('999'); await pageInput.press('Enter'); await current(2);
  await pageInput.fill('0'); await pageInput.press('Enter'); await current(1);
  await area.focus(); await area.press('PageDown'); await current(2);
  await area.press('Home'); await current(1);
  await area.press('End'); await current(2);
  await area.press('Home'); await current(1);
  await area.press('+'); assert.equal(await zoom.inputValue(),'1.25');
  await more.click(); await more.click(); await more.click();
  assert.equal(await zoom.inputValue(),'2'); assert.equal(await more.isDisabled(),true);
  await waitWidth(natural*2);
  await zoom.selectOption('0.75'); await less.click();
  assert.equal(await zoom.inputValue(),'0.5'); assert.equal(await less.isDisabled(),true);
  await area.focus(); await area.press('0'); await waitWidth(natural);
  assert.equal(await zoom.inputValue(),'fit');
  assert.ok(await noOverflow(),'Normal desktop document has no page overflow');

  for(const w of [375,262]){
   await page.setViewportSize({width:w,height:800});
   await page.waitForFunction(n=>document.querySelector('.pdf-sheet').getBoundingClientRect().width<n,w);
   assert.ok(await noOverflow(),w+'px reader has no outer horizontal overflow');
   await page.getByRole('button',{name:'更多文档工具',exact:true}).click();
   assert.equal(await fit.getAttribute('aria-pressed'),'true');
   for(const control of [prev,next,less,more,fit]){
    const {width,height}=await control.boundingBox();
    assert.ok(width>=44&&height>=44,w+'px '+await control.getAttribute('aria-label')+' target is >=44x44');
   }
   const ratio=(await width())/natural;
   const expected=[0.5,0.75,1,1.25,1.5,1.75,2].find(level=>level>ratio+0.001);
   await more.click(); assert.equal(Number(await zoom.inputValue()),expected);
   await fit.click(); assert.equal(await zoom.inputValue(),'fit');
   await page.getByRole('button',{name:'关闭文档工具',exact:true}).click();
  }
  if(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR){
   await page.setViewportSize({width:375,height:800});
   await page.screenshot({path:path.join(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR,'pdf-reader-375.png')});
  }
  await page.goto(url+'?kind=ppt');
  await page.getByText(/尚无可用的 PDF 预览/).waitFor();
  assert.equal(await page.locator('iframe, .pdf-viewer').count(),0);
  assert.equal(await open.count(),0);
  await page.goto(url+'?kind=ppt&download=1');
  assert.equal(await open.getAttribute('href'),'/api/v1/assets/synthetic-course-ppt');
  assert.equal(originalReads,0,'Fallback does not retrieve original Office bytes automatically');

  if(preview){
   await page.setViewportSize({width:1440,height:900});
   await page.goto(url+'?kind=ppt&preview=1');
   try{await count(3);}catch(error){throw new Error('PPT preview: '+previewReads+' preview reads, '+originalReads+' original reads. '+await page.locator('body').innerText(),{cause:error});}
   await waitInk(1);
   assert.ok(previewReads>0,'PDF.js reached the preview URL');
   assert.equal(originalReads,0,'PPT original never embedded');
   const slidesNatural=await width();
   await zoom.selectOption('1'); await waitWidth(slidesNatural);
   await fit.click(); await waitWidth(slidesNatural);
   await pageInput.fill('3'); await pageInput.press('Enter'); await current(3); await waitInk(3);
   await prev.click(); await current(2); await waitInk(2);
   await page.getByRole('button',{name:'全文搜索',exact:true}).click();
   const search=page.getByRole('searchbox',{name:'全文搜索',exact:true});
   await search.fill('Second slide');
   await page.getByRole('button',{name:'搜索',exact:true}).click();
   await page.locator('.pdf-search-results').getByRole('button',{name:/第 2 页/}).waitFor();
   if(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR,'ppt-preview-1440.png')});
   console.log('PASS converted PPTX route: three real slide canvases, page count, navigation, search, PDF content and safe Office fallback.');
  }else console.log('SKIP converted PPTX (set SMARTCOURSE_PPT_PREVIEW_PDF to a three-slide PDF with “Second slide” on page 2).');
  assert.deepEqual(errors,[]);
  console.log('PASS native PDF: desktop <=100% fit; 375px and 262px with 44px controls; bounded zoom and fit reset; keyboard and clamped page entry; no page exceptions.');
 }finally{
  await browser?.close();
  await server.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
