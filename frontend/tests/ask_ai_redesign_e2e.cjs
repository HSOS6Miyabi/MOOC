'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const screenshotDirectory=path.resolve(__dirname,'..','..','.playwright-mcp');
const errors=[];
let checks=0;

function check(value,message){assert(value,message);checks++;console.log('[check] '+message);}

async function pageFor(browser,mode,width,height){
  const context=await browser.newContext({viewport:{width,height}});
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  let lastQuestion='';
  await page.route('**/api/v1/**',async route=>{
    const request=route.request(),url=new URL(request.url()),pathname=url.pathname;
    const json=(status,value)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
    if(pathname==='/api/v1/assistant/options'||pathname==='/api/v1/classes/mock-class/assistant'){
      const available=mode!=='no-class'&&mode!=='unavailable';
      const reasoning_efforts=mode==='single'?['high']:['off','low','high','xhigh'];
      return json(200,{available,configured:available,enabled:true,history_available:false,name:'测试课程助教',welcome:'这里是本地测试回复。',reasoning_efforts});
    }
    if(pathname==='/api/v1/assistant/conversations'&&request.method()==='POST')return json(200,{id:'mock-conversation'});
    if(pathname==='/api/v1/assistant/conversations/mock-conversation/messages/stream'&&request.method()==='POST'){
      lastQuestion=JSON.parse(request.postData()||'{}').content||'';
      return route.fulfill({status:200,contentType:'text/event-stream',body:'event: meta\ndata: {"id":"mock-user-message","sources":[]}\n\nevent: delta\ndata: {"content":"本地测试回答"}\n\nevent: done\ndata: {"id":"mock-assistant-message"}\n\n'});
    }
    if(pathname==='/api/v1/assistant/conversations/mock-conversation'&&request.method()==='GET'){
      return json(200,{id:'mock-conversation',title:lastQuestion,context_title:'教学班学习辅导',has_more:false,messages:[
        {id:'mock-user-message',role:'user',content:lastQuestion,context_count:0,context:{}},
        {id:'mock-assistant-message',role:'assistant',content:'本地测试回答',sources:[]}
      ]});
    }
    return json(200,{});
  });
  await page.goto(`${origin}/tests/ask_ai_mock.html?mode=${mode}`,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'问 AI',exact:true}).click();
  await page.locator('.ai-window[aria-label="问 AI"]').waitFor();
  if(mode==='available'||mode==='single')await page.locator('.ai-greeting').getByText('今天想学什么？',{exact:true}).waitFor();
  else if(mode==='unavailable')await page.locator('.ai-compose').getByText('机构尚未配置 AI 服务。',{exact:true}).waitFor();
  else await page.locator('.ai-greeting').getByText('通过教师分享的邀请链接加入教学班，即可提问。',{exact:true}).waitFor();
  return {context,page};
}

async function main(){
  fs.mkdirSync(screenshotDirectory,{recursive:true});
  const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  try{
    const desktop=await pageFor(browser,'available',1440,900);
    const desktopChat=desktop.page.locator('.ai-window[aria-label="问 AI"]');
    const effortButton=desktopChat.getByRole('button',{name:'思考强度',exact:true});
    await effortButton.click();
    const slider=desktopChat.getByRole('slider',{name:'调节思考强度',exact:true});
    await slider.waitFor();
    const initial=await slider.inputValue();
    await slider.press('ArrowRight');
    check(await slider.inputValue()!==initial,'range slider changes the selected effort');
    check(await slider.getAttribute('aria-valuetext')==='低','range slider announces its selected effort');
    const effortMenu=desktopChat.locator('.ai-level-menu');
    for(const label of ['关闭','低','高','极高'])check(await effortMenu.getByRole('button',{name:label,exact:true}).isVisible(),'effort selector exposes the '+label+' option');
    await effortMenu.getByRole('button',{name:'高',exact:true}).click();
    check(await effortButton.getAttribute('aria-expanded')==='false','labelled effort button selects a value and closes the menu');

    const prompt=desktopChat.getByLabel('向 AI 提问',{exact:true});
    await prompt.fill('第一行');
    await prompt.press('Shift+Enter');
    await prompt.type('第二行');
    check(await prompt.inputValue()==='第一行\n第二行','Shift+Enter inserts a line break');
    const streamRequest=desktop.page.waitForRequest(request=>request.url().includes('/messages/stream')&&request.method()==='POST');
    const answer=desktopChat.locator('.ai-message.assistant p').filter({hasText:'本地测试回答'});
    await prompt.press('Enter');
    const request=await streamRequest;
    const payload=request.postDataJSON();
    check(payload.content==='第一行\n第二行','Enter submits the question with its line break');
    check(payload.reasoning_effort==='high','selected effort is sent with the question');
    await answer.waitFor();

    await effortButton.click();
    const desktopMenu=desktopChat.locator('.ai-level-menu');
    const desktopMenuBox=await desktopMenu.boundingBox();
    const desktopPromptBox=await desktopChat.locator('.ai-prompt').boundingBox();
    check(!!desktopMenuBox&&!!desktopPromptBox&&desktopMenuBox.y+desktopMenuBox.height<=desktopPromptBox.y+1,'desktop effort menu sits above the prompt without overlap');
    await desktop.page.screenshot({path:path.join(screenshotDirectory,'ask-ai-redesign-desktop.png'),fullPage:true,animations:'disabled'});
    console.log('[screenshot] '+path.join(screenshotDirectory,'ask-ai-redesign-desktop.png'));
    await desktop.context.close();

    const mobile=await pageFor(browser,'available',393,852);
    const mobileChat=mobile.page.locator('.ai-window[aria-label="问 AI"]');
    check(await mobileChat.getAttribute('role')==='dialog','mobile assistant opens as a dialog');
    await mobileChat.getByRole('button',{name:'思考强度',exact:true}).click();
    await mobileChat.getByRole('slider',{name:'调节思考强度',exact:true}).waitFor();
    const mobileMenuBox=await mobileChat.locator('.ai-level-menu').boundingBox();
    const mobilePromptBox=await mobileChat.locator('.ai-prompt').boundingBox();
    check(!!mobileMenuBox&&!!mobilePromptBox&&mobileMenuBox.y+mobileMenuBox.height<=mobilePromptBox.y+1,'mobile effort menu sits above the prompt without overlap');
    await mobile.page.screenshot({path:path.join(screenshotDirectory,'ask-ai-redesign-mobile.png'),fullPage:true,animations:'disabled'});
    console.log('[screenshot] '+path.join(screenshotDirectory,'ask-ai-redesign-mobile.png'));
    await mobile.context.close();

    const single=await pageFor(browser,'single',1440,900);
    check(await single.page.locator('.ai-level').count()===0,'single-effort service hides the effort control');
    check(await single.page.locator('.ai-prompt').isVisible(),'single-effort service keeps the composer visible');
    await single.context.close();

    const unavailable=await pageFor(browser,'unavailable',1440,900);
    check(await unavailable.page.locator('.ai-prompt').count()===0,'unavailable assistant hides the composer');
    await unavailable.context.close();

    const noClass=await pageFor(browser,'no-class',1440,900);
    check(await noClass.page.locator('.ai-prompt').count()===0,'missing class hides the composer');
    const noClassWindow=noClass.page.locator('.ai-window[aria-label="问 AI"]');
    const noClassBox=await noClassWindow.boundingBox();
    check(!!noClassBox&&noClassBox.height<=351,'no-class desktop assistant uses a compact height');
    await noClass.page.screenshot({path:path.join(screenshotDirectory,'ask-ai-no-class-desktop.png'),fullPage:true,animations:'disabled'});
    console.log('[screenshot] '+path.join(screenshotDirectory,'ask-ai-no-class-desktop.png'));
    await noClass.context.close();

    check(errors.length===0,'component fixture has no browser errors: '+errors.join('; '));
    console.log('[result] '+checks+' checks passed');
  }finally{
    await browser.close();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
