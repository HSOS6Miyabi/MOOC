'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const server=await createServer({
  configFile:false,root:path.resolve(__dirname,'..'),plugins:[react()],
  server:{host:'127.0.0.1',port:0,strictPort:true}
 });
 let browser;
 const errors=[];
 try{
  await server.listen();
  const address=server.httpServer.address();
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const page=await browser.newPage({viewport:{width:1000,height:900}});
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/tests/pdf_continuous_mock.html`);
  const pageInput=page.getByLabel('文档页码');
  const scrollArea=page.locator('.pdf-viewer .pdf-page');
  const sheets=scrollArea.locator('.pdf-sheet');
  const canvas=number=>scrollArea.locator(`canvas[aria-label="第 ${number} 页"]`);
  const more=page.getByRole('button',{name:'更多文档工具',exact:true});
  const close=page.getByRole('button',{name:'关闭文档工具',exact:true});
  const zoom=page.getByRole('combobox',{name:'文档缩放',exact:true});
  const openTool=async name=>{
   if(await more.isVisible())await more.click();
   await page.getByRole('button',{name,exact:true}).click();
  };
  const selectZoom=async value=>{
   if(!await zoom.isVisible())await more.click();
   await zoom.selectOption(value);
   if(await close.isVisible())await close.click();
  };
  const waitForPage=number=>page.waitForFunction(n=>document.querySelector('[aria-label="文档页码"]')?.value===String(n),number);
  const waitForSheet=number=>page.waitForFunction(n=>{
   const area=document.querySelector('.pdf-page'),sheet=area?.querySelectorAll('.pdf-sheet')[n-1];
   if(!area||!sheet)return false;
   const a=area.getBoundingClientRect(),s=sheet.getBoundingClientRect();
   return s.top<a.bottom&&s.bottom>a.top;
  },number);
  const waitForInk=number=>page.waitForFunction(n=>{
   const element=document.querySelector(`.pdf-page canvas[aria-label="第 ${n} 页"]`);
   if(!element||!element.width||!element.height)return false;
   const pixels=element.getContext('2d').getImageData(0,0,element.width,element.height).data;
   for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>0&&pixels[i]<128)return true;
   return false;
  },number);
  await page.waitForFunction(()=>document.querySelector('[aria-label="文档页码"]')?.getAttribute('max')==='2');
  await canvas(1).waitFor({state:'visible'});
  await waitForInk(1);
  assert.equal(await sheets.count(),2,'Both PDF pages have a sheet');
  assert.equal(await pageInput.inputValue(),'1');
  assert.equal(await page.getByRole('button',{name:'上一页'}).isDisabled(),true);

  await scrollArea.evaluate(area=>{
   const sheet=area.querySelectorAll('.pdf-sheet')[1];
   area.scrollTop+=sheet.getBoundingClientRect().top-area.getBoundingClientRect().top;
  });
  await waitForPage(2);
  await canvas(2).waitFor({state:'visible'});
  await waitForInk(2);
  assert.equal(await page.getByRole('button',{name:'下一页'}).isDisabled(),true);
  await scrollArea.evaluate(area=>{area.scrollTop=0;});
  await waitForPage(1);

  await page.getByRole('button',{name:'下一页'}).click();
  await waitForPage(2);
  await waitForSheet(2);
  await page.getByRole('button',{name:'上一页'}).click();
  await waitForPage(1);
  await waitForSheet(1);
  await pageInput.fill('2');
  await pageInput.press('Enter');
  await waitForPage(2);
  await waitForSheet(2);
  await pageInput.fill('1');
  await pageInput.press('Enter');
  await waitForPage(1);
  await waitForSheet(1);
  await canvas(1).waitFor({state:'visible'});

  const fitWidth=await canvas(1).evaluate(element=>element.getBoundingClientRect().width);
  await selectZoom('1.5');
  await page.waitForFunction(width=>{
   const element=document.querySelector('.pdf-page canvas[aria-label="第 1 页"]');
   return !!element&&element.getBoundingClientRect().width>width*1.4;
  },fitWidth);
  const zoomWidth=await canvas(1).evaluate(element=>element.getBoundingClientRect().width);
  assert.ok(zoomWidth>fitWidth*1.4,'Zoom enlarges the displayed page');
  assert.equal(await scrollArea.evaluate(area=>area.scrollWidth>area.clientWidth),true,'Zoomed pages can be scrolled horizontally');
  await selectZoom('1');

  const search=page.getByRole('searchbox',{name:'全文搜索',exact:true});
  await openTool('全文搜索');
  await search.fill('SmartCourse PDF.js Second Page Check');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  const result=page.locator('.pdf-search-results').getByRole('button',{name:/第 2 页/});
  await result.waitFor();
  assert.match(await result.innerText(),/SmartCourse PDF\.js Second Page Check/);
  await result.click();
  await waitForPage(2);
  await waitForSheet(2);
  await openTool('查看本页文本');
  assert.match(await page.locator('.pdf-text p').innerText(),/SmartCourse PDF\.js Second Page Check/);
  await page.getByRole('button',{name:'关闭文档工具',exact:true}).click();
  await openTool('全文搜索');
  await search.fill('Missing PDF fixture phrase');
  assert.equal(await page.locator('.pdf-search-results').count(),0);
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await page.getByText('未找到匹配内容。',{exact:true}).waitFor();
  assert.deepEqual(errors,[],'No browser exceptions');
  console.log('PDF continuous scrolling, navigation, zoom and search passed.');
 }finally{
  await browser?.close();
  await server.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
