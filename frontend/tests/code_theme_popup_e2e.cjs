'use strict';
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {tmpdir}=require('node:os');
const base=process.env.SC_COLOR_FIXTURE_URL||'http://127.0.0.1:5278/tests/semantic_colors_mock.html';
const out=process.env.SC_COLOR_OUTPUT||fs.mkdtempSync(path.join(tmpdir(),'sc-color-popups-'));
const ratio=(f,b)=>{
 const s=x=>x.match(/[\d.]+/g).slice(0,3).map(x=>Number(x)/255)
    .reduce((a,v,i)=>a+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4),0);
 const [fg,bg]=[s(f),s(b)];return Number(((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)).toFixed(2));
};
async function style(where){return where.evaluate(n=>{
 const isOpaque=s=>s&&s!=='transparent'&&s!=='rgba(0, 0, 0, 0)';
 const w=document.createTreeWalker(n,NodeFilter.SHOW_TEXT);let t;
 while(t=w.nextNode())if(t.textContent.trim()){n=t.parentElement;break;}
 const color=getComputedStyle(n).color,opacity=getComputedStyle(n).opacity;
 let x=n,bg='';while(x){bg=getComputedStyle(x).backgroundColor;if(isOpaque(bg))break;x=x.parentElement;}
 return {color,bg,opacity};
});}
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
 const evidence=[];
 try {
  for(const mobile of [false,true])for(const theme of ['light','dark']){
   const profile=mobile?'mobile':'desktop';
   const page=await b.newPage({viewport:{width:mobile?390:1150,height:850},hasTouch:mobile,isMobile:mobile,colorScheme:theme});
   try {
    await page.goto(base+'?language=java&resolved=1');
    const input=page.locator(mobile?'.cm-content':'textarea.inputarea');
    await input.focus();await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.press('Control+Space');
    const option=page.locator(mobile?'.cm-tooltip-autocomplete [aria-selected="true"]':'.suggest-widget .monaco-list-row.focused').first();
    await option.waitFor({state:'visible'});
    const row=option.locator(mobile?'.cm-completionLabel':'.monaco-highlighted-label').first();
    assert.equal(await row.textContent(),'reviewedSuggestion');
    const rowC=await style(row);
    if(!mobile){
     const toggle=page.locator('.suggest-widget .readMore').first();
     if(await toggle.isVisible())await toggle.click();
     else await page.keyboard.press('Control+Space');
    }
    const info=page.getByText('Example documentation.',{exact:true}).last();
    await info.waitFor({state:'visible',timeout:8000});
    const infoC=await style(info);
    const optionRatio=ratio(rowC.color,rowC.bg),infoRatio=ratio(infoC.color,infoC.bg);
    await page.screenshot({path:path.join(out,profile+'-'+theme+'-popup.png'),animations:'disabled'});
    evidence.push({profile,theme,optionRatio,infoRatio,rowC,infoC});
    assert(Math.min(optionRatio,infoRatio)>=4.5,JSON.stringify(evidence.at(-1)));
   }finally{await page.close();}
  }
  fs.writeFileSync(path.join(out,'popup-receipt.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});