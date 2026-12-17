'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const javaStart='public class Example {\n';
const java=javaStart+'\tString value = "<tag> & 茶"; // comment\n\n\tint n = 42;\n}\n';
const js='const value = 7;\n';
const unknown='<widget> & not a tag\n';
const plain='1 < 2\n';
const fence=(lang,source)=>'\n\n```'+lang+'\n'+source+'```';
const first='第一段包含 `inline code`。\n\n1. 第一项\n2. 第二项\n\n```java\n'+javaStart.trimEnd();
const rest='\n'+java.slice(javaStart.length)+'```'+fence('js',js)+fence('no-such-lang',unknown)+fence('',plain)+'\n\n| 项目 | 数值 |\n| --- | ---: |\n| A | 42 |\n\n<script>window.__markdownExecuted=true</script>\n\n![远程图片](https://example.invalid/remote.png)\n';
const content=first+rest;
const event=(name,data)=>'event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-ask-markdown-'));
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{entries:['tests/ask_ai_mock.html']},server:{middlewareMode:true,hmr:false}});
 let release,doneSent=false,historyReads=0,browser;
 const gate=new Promise(resolve=>{release=resolve;});
 const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
 async function split(res,value){
  const bytes=Buffer.from(value);let offset=0;
  for(const size of [1,2,3,7,11,17,29]){
   if(offset>=bytes.length)break;
   res.write(bytes.subarray(offset,offset+size));offset+=size;await delay(12);
  }
  while(offset<bytes.length){res.write(bytes.subarray(offset,offset+45));offset+=45;await delay(12);}
 }
 const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1'),p=url.pathname;
  if(!p.startsWith('/api/v1/')){vite.middlewares(req,res);return;}
  req.resume();
  if(p==='/api/v1/classes/mock-class/assistant')return json(res,{available:true,configured:true,enabled:true,history_available:true,name:'测试课程助教'});
  if(p==='/api/v1/assistant/conversations'&&req.method==='POST')return json(res,{id:'test-conversation'});
  if(p==='/api/v1/assistant/conversations/test-conversation/messages/stream'){
   res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'});res.flushHeaders();
   void (async()=>{
    await split(res,event('meta',{id:'assistant-message',sources:[]})+event('delta',{content:first}));
    await gate;
    const pieces=[rest.slice(0,30),rest.slice(30,65),rest.slice(65,110),rest.slice(110)];
    for(const piece of pieces)await split(res,event('delta',{content:piece}));
    doneSent=true;res.end(event('done',{id:'assistant-message'}));
   })().catch(error=>res.destroy(error));
   return;
  }
  if(p==='/api/v1/assistant/conversations/test-conversation'){
   historyReads++;
   return json(res,{id:'test-conversation',title:'测试问题',context_title:'教学班学习辅导',has_more:false,messages:[
    {id:'user-message',role:'user',content:'测试问题',context_count:0},
    {id:'assistant-message',role:'assistant',content,sources:[]}
   ]});
  }
  if(p==='/api/v1/assistant/conversations'&&req.method==='GET'){
   return json(res,{items:[{id:'test-conversation',title:'测试问题',context_title:'教学班学习辅导',updated_at:'2026-12-17T00:00:00Z'}],has_more:false});
  }
  res.writeHead(404);res.end();
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const remote=[],errors=[];

  page.on('pageerror',error=>errors.push(error.message));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin===origin)return route.continue();
   remote.push(url.href);return route.abort();
  });
  await page.goto(origin+'/tests/ask_ai_mock.html');
  await page.getByRole('button',{name:'问 AI',exact:true}).click();
  const chat=page.locator('.ai-window[aria-label="问 AI"]');
  const prompt=chat.getByLabel('向 AI 提问',{exact:true});
  await prompt.fill('测试问题');await prompt.press('Enter');
  const answer=chat.locator('.ai-message.assistant');
  await answer.getByText('第一段包含',{exact:false}).waitFor();
  const javaBlock=answer.locator('pre code.language-java');
  await javaBlock.locator('.ai-code-keyword').first().waitFor();
  assert.equal(await javaBlock.textContent(),javaStart,'Incomplete streamed fence preserves code');
  assert.equal(doneSent,false,'First delta is visible while the stream is open');
  release();
  async function checkMarkdown(){
   await answer.locator('table').waitFor();
   assert.equal(await answer.locator('p').first().locator('code').textContent(),'inline code');
   assert.deepEqual(await answer.locator('ol li').allTextContents(),['第一项','第二项']);
   const keyword=javaBlock.locator('.ai-code-keyword').first();
   await keyword.waitFor();
   assert.equal(await keyword.textContent(),'public');
   await answer.locator('code.language-js .ai-code-keyword').first().waitFor();
   assert.equal(await javaBlock.textContent(),java);
   assert.equal(await javaBlock.evaluate(el=>{
    const range=document.createRange();range.selectNodeContents(el);return range.toString();
   }),java,'Selection contains the original text, including tabs and blank lines');
   assert.equal(await javaBlock.evaluate(el=>getComputedStyle(el).whiteSpace),'pre');
   assert.notEqual(await keyword.evaluate(el=>getComputedStyle(el).color),await javaBlock.evaluate(el=>getComputedStyle(el).color));
   assert((await javaBlock.locator('.ai-code-string').allTextContents()).join('').includes('<tag> & 茶'));
   assert((await javaBlock.locator('.ai-code-comment').allTextContents()).join('').includes('// comment'));
   assert.equal(await javaBlock.locator('.ai-code-number').textContent(),'42');
   assert.equal(await answer.locator('pre code.language-js').textContent(),js);
   for(const [selector,expected] of [['pre code.language-no-such-lang',unknown],['pre code:not([class])',plain],['p code','inline code']]){
    const block=answer.locator(selector);
    assert.equal(await block.textContent(),expected);assert.equal(await block.locator('*').count(),0);
   }
   assert.deepEqual(await answer.locator('table th').allTextContents(),['项目','数值']);
   assert.deepEqual(await answer.locator('table td').allTextContents(),['A','42']);
   assert.equal(await answer.locator('script').count(),0);
   assert.equal(await answer.locator('img[src^="https://example.invalid"]').count(),0);
   assert.equal(await page.evaluate(()=>window.__markdownExecuted),undefined);
  }
  await checkMarkdown();
  await page.waitForFunction(()=>!document.querySelector('.ai-prompt textarea')?.disabled);
  assert.equal(doneSent,true);assert(historyReads>=1);
  await chat.getByRole('button',{name:'开始新对话',exact:true}).click();
  await chat.getByRole('button',{name:'历史会话',exact:true}).click();
  await chat.locator('.ai-history-select').filter({hasText:'测试问题'}).click();
  await checkMarkdown();
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(r=>/monaco-editor|editor_api/.test(r.name))),false,'Chat highlighting does not load Monaco');
  assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);
  console.log('PASS streamed partial fence and historical Markdown: Java/JS highlighting, exact text and whitespace, plain fallbacks and inert content');
 }finally{
  release();if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));await vite.close();
 }
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
