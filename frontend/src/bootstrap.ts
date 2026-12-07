const title=document.getElementById('startup-title');
const message=document.getElementById('startup-message');
if(title&&message){
 title.textContent='正在加载智慧课程平台';
 message.textContent='正在检查浏览器兼容性…';
 const unsupported=()=>{
  title.textContent='请升级浏览器';
  message.textContent='智慧课程平台需要支持 AVIF 图片的现代浏览器。请升级 Chrome、Edge、Firefox 或 Safari 后重新访问。';
 };
 const image=new Image();
 const timer=window.setTimeout(unsupported,10000);
 image.onerror=()=>{clearTimeout(timer);unsupported();};
 image.onload=()=>{
  clearTimeout(timer);
  if(image.naturalWidth!==1||image.naturalHeight!==1){unsupported();return;}
  message.textContent='正在加载应用…';
  void import('./main').catch(()=>{
   title.textContent='应用加载失败';
   message.textContent='请检查网络连接并刷新页面。';
  });
 };
 image.src='data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAL21kYXQSAAoIGAAGiAhoNCAyGREBqkAAeQAA/1rLPaqbmbC7JQD+xWu+DTY=';
}
