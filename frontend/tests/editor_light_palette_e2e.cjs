'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {variants,fixturePlugin,actualAttempt,hasEditorText}=require('./code_editor_viewport_e2e.cjs');

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-light-palette-'));
 const artifacts=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||temp;
 fs.mkdirSync(artifacts,{recursive:true});
 const root=path.resolve(__dirname,'..');
 const vite=await createServer({configFile:false,root,cacheDir:temp,plugins:[fixturePlugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
   const code='interface Renderer { int width(); }\nclass Page implements Renderer {\n  static final int DEFAULT_WIDTH = 80;\n  private int column;\n  public int width() { return column + DEFAULT_WIDTH; }\n}\nrecord Layout(int size) {}\n';
   const lightTypography=new Map();
   for(const width of [1440,390]){
    const mobile=width<768,page=await browser.newPage({viewport:{width,height:900},colorScheme:'light',hasTouch:mobile,isMobile:mobile});
    try{
     const {editor,input,errors}=await actualAttempt(page,base,{...variants.java,file:'Layout.java',entry:'Page'},code,'light',0,mobile);
     const palette=editor.locator('xpath=ancestor-or-self::*[@data-code-scheme]').first();
     await palette.waitFor();
     const colors=await palette.evaluate(el=>{
      const css=getComputedStyle(el),pick=k=>css.getPropertyValue('--sc-'+k).trim();
      return Object.fromEntries(['bg','line','class','interface','primitive','method','static-method','function',
       'variable','constant','field','property','overloaded-operator'].map(k=>[k,pick(k)]));
     });
     const linear=c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
     const luminance=hex=>hex.slice(1).match(/../g).map(c=>linear(parseInt(c,16)/255))
      .reduce((total,value,i)=>total+value*[0.2126,0.7152,0.0722][i],0);
     assert.equal(new Set(Object.values(colors)).size,Object.keys(colors).length,'each sampled symbol role uses a distinct light-mode color');
     for(const [role,hex] of Object.entries(colors)){
      if(role==='bg'||role==='line')continue;
      for(const bg of ['bg','line'])assert((luminance(colors[bg])+0.05)/(luminance(hex)+0.05)>=4.5,role+' must be readable on '+bg);
     }
     const styles={};
     for(const role of ['class','interface','primitive']){
      const token=editor.locator('.sc-code-'+role).first();
      await token.waitFor();
      const rgb=colors[role].slice(1).match(/../g).map(v=>parseInt(v,16)).join(', ');
      const style=await token.evaluate(el=>{const s=getComputedStyle(el);return {color:s.color,typography:[s.fontFamily,s.fontSize,s.fontWeight,s.fontStyle]};});
      assert.equal(style.color,`rgb(${rgb})`);
      styles[role]=style.typography;
     }
     lightTypography.set(width,styles);
     await page.screenshot({path:path.join(artifacts,`light-symbol-roles-${width}.png`),animations:'disabled'});
     await input.focus();
     await page.keyboard.press('Control+End');
     await page.keyboard.type('// typing check');
     await hasEditorText(editor,mobile,'typing check');
     await page.screenshot({path:path.join(artifacts,`light-symbol-roles-typing-${width}.png`),animations:'disabled'});
     assert.deepEqual(errors,[]);
    }finally{await page.close();}
   }

   for(const width of [1440,390]){
    const mobile=width<768,page=await browser.newPage({viewport:{width,height:900},colorScheme:'dark',hasTouch:mobile,isMobile:mobile});
    try{
     await page.addInitScript(()=>localStorage.setItem('smartcourse.editor.display.v1',JSON.stringify({theme:'kenvix-dark'})));
     // fixture theme 'light' avoids its legacy test-only switch to Monaco's stock dark theme.
     const {editor,errors}=await actualAttempt(page,base,{...variants.java,file:'Layout.java',entry:'Page'},code,'light',0,mobile);
     const palette=editor.locator('xpath=ancestor-or-self::*[@data-code-scheme="dark"]').first();
     await palette.waitFor();
     const colors=await palette.evaluate(el=>{
      const css=getComputedStyle(el);
      return Object.fromEntries(['bg','class','interface','primitive'].map(role=>[role,css.getPropertyValue('--sc-'+role).trim()]));
     });
     assert.deepEqual(colors,{bg:'#262626',class:'#4ec9b0',interface:'#b9d7a3',primitive:'#75cfff'});
     for(const role of ['class','interface','primitive']){
      const token=editor.locator('.sc-code-'+role).first();
      await token.waitFor();
      const style=await token.evaluate(el=>{const s=getComputedStyle(el);return [s.fontFamily,s.fontSize,s.fontWeight,s.fontStyle];});
      assert.deepEqual(style,lightTypography.get(width)[role],role+' typography must not change with theme');
     }
     await page.screenshot({path:path.join(artifacts,`kenvix-dark-reference-${width}.png`),animations:'disabled'});
     assert.deepEqual(errors,[]);
    }finally{await page.close();}
   }
  console.log('PASS real desktop/mobile light colors, typing and unchanged Kenvix dark typography/reference screenshots');
 }finally{await browser?.close();await vite.close();fs.rmSync(temp,{force:true,recursive:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
