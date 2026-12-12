(function () {
  var title = document.getElementById('startup-title');
  var message = document.getElementById('startup-message');
  var image = new Image();
  var state = 'checking';
  window.__smartcourseAvifSupport = state;
  function complete(supported) {
    if (state !== 'checking') return;
    state = supported ? 'supported' : 'unsupported';
    window.__smartcourseAvifSupport = state;
    window.clearTimeout(timer);
    if (!supported && title && message) {
      title.parentElement.setAttribute('data-stage', 'error');
      title.textContent = '请升级浏览器';
      message.textContent = '智慧课程平台需要支持 AVIF 图片的现代浏览器。请升级 Chrome、Edge、Firefox 或 Safari 后重新访问。';
    }
    if (document.createEvent) {
      var event = document.createEvent('Event');
      event.initEvent('smartcourse-avif-support', false, false);
      window.dispatchEvent(event);
    }
  }
  var timer = window.setTimeout(function () { complete(false); }, 10000);
  image.onload = function () { complete(image.naturalWidth === 1 && image.naturalHeight === 1); };
  image.onerror = function () { complete(false); };
  image.src = 'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAL21kYXQSAAoIGAAGiAhoNCAyGREBqkAAeQAA/1rLPaqbmbC7JQD+xWu+DTY=';
}());
