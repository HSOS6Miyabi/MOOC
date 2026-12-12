'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const screenshotDirectory=path.resolve(__dirname,'..','..','.playwright-mcp');
let checks=0;

function check(value,message){assert(value,message);checks++;console.log('[check] '+message);}

async function checkViewport(browser,{width,height,name}){
 const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();
 page.setDefaultTimeout(15000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 try{
  await page.goto(`${origin}/tests/user_identity_spacing_mock.html`,{waitUntil:'domcontentloaded'});
  await page.locator('.identity-case[data-size="32"] .identity-name').waitFor();
  for(const size of [32,72]){
   const group=page.locator(`.identity-case[data-size="${size}"] .compact-user-identity`);
   const result=await group.evaluate(node=>{
    const parent=node.closest('.profile-summary'),text=node.querySelector('.identity-text'),name=node.querySelector('.identity-name'),account=node.querySelector('.identity-account');
    const rect=element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
    const style=element=>getComputedStyle(element);
    const nameStyle=style(name),accountStyle=style(account),textStyle=style(text);
    return {
     group:rect(node),parent:rect(parent),text:rect(text),name:rect(name),account:rect(account),
     nameFont:parseFloat(nameStyle.fontSize),nameLine:parseFloat(nameStyle.lineHeight),
     accountFont:parseFloat(accountStyle.fontSize),accountLine:parseFloat(accountStyle.lineHeight),
     gap:parseFloat(textStyle.rowGap),nameOverflow:nameStyle.textOverflow,nameWhiteSpace:nameStyle.whiteSpace,
     accountOverflow:accountStyle.textOverflow,accountWhiteSpace:accountStyle.whiteSpace,
     documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth
    };
   });
   check(result.nameLine>=1.4*result.nameFont,`${name} ${size}px name line height is at least 1.4× its font size`);
   check(result.accountLine>=1.5*result.accountFont,`${name} ${size}px account line height is at least 1.5× its font size`);
   check(result.gap===4,`${name} ${size}px identity text has a 4px name-to-account gap`);
   check(result.name.bottom<=result.account.top,`${name} ${size}px name and account lines do not overlap`);
   check(result.group.left>=result.parent.left&&result.group.right<=result.parent.right+1,`${name} ${size}px identity stays within its row`);
   check(result.text.left>=result.group.left&&result.text.right<=result.group.right+1&&result.account.right<=result.text.right+1,`${name} ${size}px text stays within the identity block`);
   check(result.nameOverflow==='ellipsis'&&result.nameWhiteSpace==='nowrap'&&result.accountOverflow==='ellipsis'&&result.accountWhiteSpace==='nowrap',`${name} ${size}px long labels clip with ellipses`);
   check(result.documentWidth<=result.viewportWidth,`${name} ${size}px identity causes no horizontal page overflow`);
   console.log('[geometry] '+name+' '+size+'px '+JSON.stringify(result));
  }
  await page.screenshot({path:path.join(screenshotDirectory,`user-identity-spacing-${name}.png`),fullPage:true,animations:'disabled'});
  console.log('[screenshot] '+path.join(screenshotDirectory,`user-identity-spacing-${name}.png`));
  check(errors.length===0,`${name} fixture has no browser errors`);
 }finally{await context.close();}
}

async function main(){
 const fs=require('node:fs');fs.mkdirSync(screenshotDirectory,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
  await checkViewport(browser,{width:1440,height:900,name:'desktop'});
  await checkViewport(browser,{width:393,height:852,name:'mobile'});
  console.log('[result] '+checks+' checks passed');
 }finally{await browser.close();}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
