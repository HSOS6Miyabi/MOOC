(function () {
  var title = document.getElementById('startup-title');
  var message = document.getElementById('startup-message');
  function recoverModule(event) {
    var script = event.target;
    if (!message || !message.isConnected) return;
    if (event.type === 'error' && !(script instanceof HTMLScriptElement &&
        script.type === 'module' && script.src.indexOf(location.origin + '/assets/') === 0)) return;
    var key = 'smartcourse:startup-retry';
    try {
      var now = Date.now();
      if (now - Number(sessionStorage.getItem(key) || 0) > 60000) {
        sessionStorage.setItem(key, String(now));
        location.reload();
        return;
      }
    } catch (_) {}
    message.textContent = '应用资源加载失败，请刷新页面重试。';
    message.parentElement.setAttribute('data-stage', 'error');
  }
  window.addEventListener('error', recoverModule, true);
  window.addEventListener('vite:preloadError', recoverModule);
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
