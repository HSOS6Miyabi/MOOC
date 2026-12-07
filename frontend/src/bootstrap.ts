const browser=window as Window&{__smartcourseAvifSupport?:'checking'|'supported'|'unsupported'};
const title=document.getElementById('startup-title');
const message=document.getElementById('startup-message');

function start(){
 if(!title||!message)return;
 if(browser.__smartcourseAvifSupport==='unsupported')return;
 if(browser.__smartcourseAvifSupport!=='supported'){
  title.textContent='应用加载失败';
  message.textContent='请检查网络连接并刷新页面。';
  return;
 }
 message.textContent='正在加载应用…';
 void import('./main').catch(()=>{
  title.textContent='应用加载失败';
  message.textContent='请检查网络连接并刷新页面。';
 });
}

if(browser.__smartcourseAvifSupport==='checking'){
 browser.addEventListener('smartcourse-avif-support',start,{once:true});
}else{
 start();
}
