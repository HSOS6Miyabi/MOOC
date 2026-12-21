'use strict';
const fs = require('node:fs');
const path = require('node:path');

function createCapture(group) {
  const root = process.env.SMARTCOURSE_VISUAL_DIR;
  if (!root) return async () => {};
  const directory = path.join(root, group);
  fs.mkdirSync(directory, { recursive: true });
  return async (page, name, {structuralOnly=false}={}) => {
    const key = name.replace(/[^a-zA-Z0-9_-]+/g, '-');
    if(structuralOnly){
      // This failure-only capture is confined to the synthetic test page and masks text entry/identity/editor content.
      const mask=[page.locator('input,textarea,[contenteditable],.identity-text,.user-identity,.markdown-body,.monaco-editor,.cm-editor')];
      await page.screenshot({type:'jpeg',quality:85,timeout:5000,mask,path:path.join(directory,key+'-structural.jpg')});
      console.log('[visual] '+group+'/'+key+'-structural');
      return;
    }
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    const state = await page.evaluate(() => {
      const visible = element => {
        const r = element.getBoundingClientRect(), style = getComputedStyle(element);
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
      };
      const dialogs = Array.from(document.querySelectorAll('dialog[open],[role="dialog"],.ai-window')).filter(visible).map(element => ({...rect(element), scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, overflowY: getComputedStyle(element).overflowY}));
      const overflowing = Array.from(document.querySelectorAll('main *')).filter(element => {
        if (!visible(element) || element.closest('.table-scroll,.tabs,.course-list,.monaco-editor,.cm-editor,.pdf-viewer,.markdown-editor,.ai-window,dialog,[role="dialog"]')) return false;
        const r = element.getBoundingClientRect();
        return r.left < -2 || r.right > innerWidth + 2;
      }).slice(0, 30).map(element => ({ tag: element.tagName, className: String(element.className?.baseVal || element.className || '').slice(0, 100), ...rect(element) }));
      return { viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth, documentHeight: document.documentElement.scrollHeight, scrollY, title: document.querySelector('main h1')?.textContent || '', dialogs, overflowing };
    });
    const base = path.join(directory, key);
    const options = { type: 'jpeg', quality: 86, animations: 'disabled', timeout: 20000 };
    if (state.documentHeight > state.viewport.height + 50 || state.dialogs.length) {
      await page.screenshot({ ...options, path: base + '-viewport.jpg' });
    }
    await page.evaluate(() => window.scrollTo(0,0));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    try {
      await page.screenshot({ ...options, path: base + '.jpg', fullPage: true });
    } finally {
      await page.evaluate(y => window.scrollTo(0,y),state.scrollY);
    }
    fs.writeFileSync(base + '.json', JSON.stringify(state, null, 2) + '\n');
    if(/^(11a-class-directory-intermediate|12a-classroom-navigation-mobile|admin-filter-alignment-1280|admin-directory-columns-320)$/.test(key)){
      const jpeg=await page.screenshot({type:'jpeg',quality:56,animations:'disabled',timeout:20000});
      const parts=jpeg.toString('base64').match(/.{1,6000}/g)||[];
      parts.forEach((part,i)=>console.log('MOOC_VISUAL '+key+' '+(i+1)+'/'+parts.length+' '+part));
    }
    console.log('[visual] ' + group + '/' + key + ' ' + state.viewport.width + 'x' + state.viewport.height + ' document=' + state.documentWidth + 'x' + state.documentHeight);
  };
}
module.exports = { createCapture };
