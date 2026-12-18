import {loadHomepage} from './lib/homepageEntry';
const browser=window as Window&{__smartcourseAvifSupport?:'checking'|'supported'|'unsupported'};
const title=document.getElementById('startup-title');
const message=document.getElementById('startup-message');

function start(){
 if(!title||!message)return;
 if(browser.__smartcourseAvifSupport==='unsupported')return;
 if(browser.__smartcourseAvifSupport!=='supported'){
  title.parentElement?.setAttribute('data-stage','error');
  title.textContent='应用加载失败';
  message.textContent='请检查网络连接并刷新页面。';
  return;
 }
 title.parentElement?.setAttribute('data-stage','app');
 message.textContent='正在加载应用…';
 void import('./main').catch(()=>{
  title.parentElement?.setAttribute('data-stage','error');
  title.textContent='应用加载失败';
  message.textContent='请检查网络连接并刷新页面。';
 });
 // A direct public landing navigation should not pay a second waterfall after
 // the session decision. Login/join/workspace URLs never request its artwork.
 if(location.pathname==='/'&&!location.search&&!location.hash)void loadHomepage().catch(()=>{});
}

function waitForCapability(){
 if(browser.__smartcourseAvifSupport==='checking'){
  browser.addEventListener('smartcourse-avif-support',start,{once:true});
 }else start();
}
if(browser.__smartcourseAvifSupport===undefined){
 // Allow installations with a script-src policy that disallows inline code.
 // The normal release path already ran the inlined probe and never fetches it.
 const probe=document.createElement('script');
 probe.src='/browser-capability.js';
 probe.onload=waitForCapability;probe.onerror=start;
 document.head.appendChild(probe);
}else waitForCapability();
