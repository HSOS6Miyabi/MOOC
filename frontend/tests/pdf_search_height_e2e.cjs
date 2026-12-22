'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const pages=16,objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+Array.from({length:pages},(_,i)=>(4+i*2)+' 0 R').join(' ')+'] /Count '+pages+' >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 for(let n=0;n<pages;n++){
  const ref=4+n*2,stream='BT /F1 18 Tf 25 75 Td (SearchNeedle on page '+(n+1)+') Tj ET';
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 120] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(ref+1)+' 0 R >>',
   '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
 }
 let raw='%PDF-1.4\n';const offsets=[];
 for(const [i,value] of objects.entries()){offsets.push(raw.length);raw+=(i+1)+' 0 obj\n'+value+'\nendobj\n';}
 const xref=raw.length;raw+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
 const pdf=Buffer.from(raw);
 let originalReads=0;
 const plugin={name:'embedded-height-synthetic',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   const pathname=new URL(req.url,'http://localhost').pathname;
   const json=value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
   if(pathname==='/api/v1/assets/height-doc-asset/metadata')return json({id:'height-doc-asset',state:'ready',media_type:'application/pdf',preview_ready:true,metadata:{worksheet_previews:[{name:'预算',rows:Array.from({length:60},(_,i)=>[i+1,'合成数据','一段较长的合成文本用于滚动和换行'])},{name:'记录',rows:Array.from({length:40},(_,i)=>[i+1,'另一工作表'])}]}});
   if(pathname==='/api/v1/assets/height-doc-asset/preview'){res.writeHead(200,{'content-type':'application/pdf'});return res.end(pdf);}
   if(pathname==='/api/v1/classes/height-class/progress')return json({items:[]});
   if(pathname==='/api/v1/classes/height-class/items/height-doc/learning')return json({completed:false,active_seconds:70,watched_ratio:0,last_position:0});
   if(pathname==='/api/v1/assets/height-doc-asset'||pathname==='/api/v1/assets/height-ppt'){originalReads++;res.writeHead(404);return res.end();}
   if(pathname.startsWith('/api/')){res.writeHead(404);return res.end();}
   next();
  });
 }};
 const port=await new Promise((resolve,reject)=>{const reservation=net.createServer();reservation.on('error',reject);reservation.listen(0,'127.0.0.1',()=>{const port=reservation.address().port;reservation.close(error=>error?reject(error):resolve(port));});});
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-embedded-height-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react(),plugin],server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const width of [320,1440]){
   const page=await browser.newPage({viewport:{width,height:800},hasTouch:width===320,isMobile:width===320});
   try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+'/tests/embedded_viewport_resize_fixture.html');
    const pdfView=page.locator('.pdf-viewer').first();
    await pdfView.locator('[data-pdf-page-count]').getByText('16',{exact:true}).waitFor();
    const openSearch=async()=>{
     const more=pdfView.getByRole('button',{name:'更多文档工具',exact:true});
     if(await more.isVisible())await more.click();
     await pdfView.getByRole('button',{name:'全文搜索',exact:true}).click();
    };
    await openSearch();
    await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('SearchNeedle');
    await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
    const results=pdfView.getByRole('region',{name:'文档搜索结果'});await results.getByText('找到 16 个包含该关键词的页面。').waitFor();
    const grip=pdfView.getByRole('separator',{name:'调整搜索结果区高度'}),mainGrip=pdfView.getByRole('separator',{name:'调整文档阅读区高度'});
    const reading=pdfView.getByRole('region',{name:'文档阅读区'});
    const measure=loc=>loc.evaluate(el=>el.getBoundingClientRect().height);
    const natural=await measure(results),mainHeight=await measure(reading);
    const documentY=()=>reading.evaluate(el=>el.getBoundingClientRect().top+scrollY);
    const mainY=await documentY();
    assert.equal(natural,220,'default search layout remains 220px');
    const metrics=await results.evaluate(el=>({scroll:el.scrollHeight,top:el.scrollTop}));
    assert.ok(metrics.scroll>natural+100&&metrics.top===0);
    const handle=await results.elementHandle();
    await results.evaluate(el=>el.scrollTop=121);
    await grip.press('ArrowDown');assert.equal(await measure(results),252);
    assert.ok(await results.evaluate(el=>el.scrollTop>=115),'preserves result scroll anchor');
    assert.equal(await measure(reading),mainHeight,'independent from main PDF height');
    await grip.press('Enter');assert.equal(await measure(results),220);
    assert.ok(Math.abs(await documentY()-mainY)<1,'reset restores exact default canvas placement');
    await grip.evaluate(el=>el.scrollIntoView({block:'center'}));
    const b=await grip.boundingBox();assert.ok(b.width>=44&&b.height>=(width===320?44:24));
    const x=b.x+b.width/2,y=b.y+b.height/2;
    if(width===320){
     const cdp=await page.context().newCDPSession(page);
     try{
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+64}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
     }finally{await cdp.detach();}
    }else{
     await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+64,{steps:4});await page.mouse.up();
    }
    assert.ok(Math.abs(await measure(results)-284)<=2);
    assert.equal(await results.evaluate((el,old)=>el===old,handle),true,'same scroll container');
    assert.equal(await mainGrip.count(),1);
    await results.evaluate(el=>el.scrollTop=el.scrollHeight);
    const last=results.getByRole('button',{name:/第 16 页/});
    const itemBox=await last.boundingBox(),gripBox=await grip.boundingBox();
    assert.ok(itemBox.y+itemBox.height<=gripBox.y+1,'last result stays above grip when scrolled to end');
    await last.click();
    assert.equal(await pdfView.getByRole('spinbutton',{name:'文档页码'}).inputValue(),'16');
    assert.equal(await measure(reading),mainHeight);
    await openSearch();
    await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('no-matches-for-this');
    await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
    await results.getByText('未找到匹配内容。').waitFor();
    assert.equal(await grip.count(),0);assert.ok(await measure(results)<85);
    await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('page 16');
    await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
    await results.getByText('找到 1 个包含该关键词的页面。').waitFor();
    assert.equal(await grip.count(),0);assert.ok(await measure(results)<110,'one hit is not expanded to the saved long-list height');
    await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('SearchNeedle');
    await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
    await results.getByText('找到 16 个包含该关键词的页面。').waitFor();
    assert.ok(Math.abs(await measure(results)-284)<=2,'same document retains preferred search height');
    await page.reload();
    await pdfView.locator('[data-pdf-page-count]').getByText('16',{exact:true}).waitFor();
    await openSearch();
    await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('SearchNeedle');
    await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
    await results.getByText('找到 16 个包含该关键词的页面。').waitFor();
    assert.equal(await measure(results),220,'height is local to current viewer lifetime');
    console.log(JSON.stringify({width,defaultHeight:natural,dragHeight:284,lastResultNavigated:16,sameDocumentHeightRetained:true}));
   }finally{await page.close();}
  }
  assert.equal(originalReads,0);
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});