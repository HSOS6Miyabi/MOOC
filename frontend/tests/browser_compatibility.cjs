'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCapture } = require('./visual_capture.cjs');

function loadPlaywright() {
  const configured = process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE;
  if (configured) return require(configured);
  try { return require('playwright'); }
  catch { throw new Error('Playwright was not found. Set SMARTCOURSE_PLAYWRIGHT_PACKAGE.'); }
}

async function main() {
  const root = path.resolve(__dirname, '..', '..');
  const configPath = process.env.SMARTCOURSE_UI_CONFIG || path.join(root, '.local', 'ui-final-e2e-session.json');
  const ciFlow = path.join(root, '.local', 'ui-final-full-flow-ci.json');
  const flowPath = process.env.SMARTCOURSE_UI_RESULT || (fs.existsSync(ciFlow) ? ciFlow : path.join(__dirname, 'results', 'ui-final-full-flow-local.json'));
  const resultPath = process.env.SMARTCOURSE_COMPAT_RESULT || path.join(root, '.local', 'ui-browser-compatibility.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const fixture = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
  assert.ok(fixture.passed && fixture.ids && fixture.fixtureNames, 'Run the three-role full flow successfully before browser compatibility testing.');
  const names = fixture.fixtureNames;
  const ids = fixture.ids;
  const pw = loadPlaywright();
  const targets = [
    { name: 'desktop-chromium', engine: 'chromium', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-edge', engine: 'chromium', launch: { channel: 'msedge' }, options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-firefox', engine: 'firefox', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-webkit', engine: 'webkit', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'android-chrome-emulated', engine: 'chromium', mobile: true, options: pw.devices['Pixel 7'] || { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } },
    { name: 'ios-safari-emulated', engine: 'webkit', mobile: true, options: pw.devices['iPhone 15'] || { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } },
  ];
  const results = [];
  for (const target of targets) {
    const checks = [];
    const capture = createCapture(target.name);
    const consoleErrors = [];
    const pageErrors = [];
    let browser;
    async function layout(page, name) {
      try {
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1, null, { timeout: 10000 });
      } catch {
        const state = await page.evaluate(() => ({
          viewport: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          overflowing: Array.from(document.querySelectorAll('body *')).filter(element => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && (rect.right > innerWidth + 1 || rect.left < -1) &&
              !element.closest('.table-scroll,.tabs,.course-list,.monaco-editor');
          }).slice(0, 30).map(element => {
            const rect = element.getBoundingClientRect();
            return { tag: element.tagName, className: element.getAttribute('class'), left: rect.left, right: rect.right, width: rect.width, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
          })
        }));
        checks.push({ name, ...state });
        throw new Error(name + ': horizontal document overflow: ' + JSON.stringify(state));
      }
      const state = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
      checks.push({ name, ...state });
      if (target.engine === 'webkit') {
        const selectLayouts = await page.locator('select:not([multiple]):not([size]):visible').evaluateAll(elements => elements.map(el => {
          const style = getComputedStyle(el);
          const lineHeight = parseFloat(style.lineHeight);
          const contentHeight = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
          return { label: el.getAttribute('aria-label') || el.selectedOptions[0]?.textContent || '', appearance: style.appearance, backgroundImage: style.backgroundImage, contentHeight, lineHeight };
        }));
        for (const select of selectLayouts) {
          assert.equal(select.appearance, 'none', name + ': single-select uses consistent rendering');
          assert.notEqual(select.backgroundImage, 'none', name + ': single-select shows a dropdown indicator');
          assert.ok(select.contentHeight >= select.lineHeight - 1, name + ': selected text fits vertically: ' + JSON.stringify(select));
        }
        checks.push({ name: name + ' single-select rendering', checked: selectLayouts.length });
      }
      if (target.name === 'desktop-chromium' || target.mobile) await capture(page, name);
    }
    async function rolePage(role) {
      const context = await browser.newContext(target.options);
      if (target.name === 'desktop-chromium') {
        await context.addInitScript(() => {
          Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
        });
      }
      await context.addCookies([{
        name: 'smartcourse_session',
        value: config.users[role].session,
        url: config.origin,
        httpOnly: true,
        secure: new URL(config.origin).protocol === 'https:',
        sameSite: 'Lax'
      }]);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      page.on('console', message => { if (message.type() === 'error') consoleErrors.push(role + ': ' + message.text()); });
      page.on('pageerror', error => pageErrors.push(role + ': ' + error.message));
      await page.goto(config.origin, { waitUntil: 'domcontentloaded' });
      await page.locator('.shell').waitFor({ state: 'visible' });
      const identity = await page.evaluate(async () => (await (await fetch('/api/v1/me')).json()).user);
      assert.equal(identity.platform_role, role);
      await layout(page, role + ' home');
      return page;
    }
    async function openClass(page) {
      await page.locator('.class-card').filter({ hasText: names.className }).click();
      await page.getByRole('heading', { name: names.className, exact: true }).waitFor({ state: 'visible' });
    }
    async function selectTab(page, name) {
      await page.getByRole('tab', { name, exact: true }).click();
    }
    async function clickNav(page, name) {
      if (target.mobile) await page.getByRole('button', { name: '打开导航' }).click();
      await page.getByRole('button', { name }).click();
    }
    try {
      browser = await pw[target.engine].launch({ headless: true, ...(target.launch || {}) });
      const teacher = await rolePage('teacher');
      await openClass(teacher);
      await selectTab(teacher, '成员与入班');
      await teacher.getByRole('cell', { name: config.users.student.displayName, exact: true }).waitFor({ state: 'visible' });
      await layout(teacher, 'teacher roster');
      await selectTab(teacher, '学习与成绩统计');
      await selectTab(teacher, '作业、实验与考试统计');
      await teacher.getByRole('cell', { name: names.homeworkName, exact: true }).first().waitFor({ state: 'visible' });
      await teacher.locator('canvas').first().waitFor({ state: 'visible' });
      await layout(teacher, 'teacher exam statistics');
      await teacher.context().close();

      const student = await rolePage('student');
      await student.getByRole('button', { name: '问 AI' }).click();
      const ai = student.locator('.ai-window[aria-label="问 AI"]');
      await ai.getByLabel('辅导教学班').selectOption(ids.classId);
      await ai.getByLabel('向 AI 提问').waitFor({ state: 'visible' });
      assert.equal(await ai.getByLabel('辅导教学班').inputValue(), ids.classId);
      await layout(student, 'student home tutoring');
      await ai.getByRole('button', { name: '关闭 AI' }).click();
      await openClass(student);
      await student.getByRole('navigation', { name: '课程章节', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await student.locator('.class-card').filter({ hasText: names.collectionName }).count(), 0,
        'the sole course collection opens directly for a student');
      const lessonButton = student.getByRole('navigation', { name: '课程章节', exact: true })
        .getByRole('button').filter({ has: student.getByText(names.lessonName, { exact: true }) });
      await lessonButton.waitFor({ state: 'visible' });
      const [learningResponse] = await Promise.all([
        student.waitForResponse(response =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/classes/' + ids.classId + '/items/' + ids.itemId + '/learning'),
        lessonButton.click()
      ]);
      assert.ok(learningResponse.ok(), 'Saving a browser compatibility learning event must succeed: HTTP ' + learningResponse.status());
      assert.match(learningResponse.request().postDataJSON().event_id,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      if (target.name === 'desktop-chromium') {
        assert.equal(await student.evaluate(() => typeof crypto.randomUUID), 'undefined');
      }
      checks.push({ name: 'learning event UUID', passed: true });
      await student.getByRole('heading', { name: names.lessonName, exact: true }).waitFor({ state: 'visible' });
      await student.getByText('已完成', { exact: true }).waitFor({ state: 'visible' });
      const comment = 'Browser compatibility discussion: ' + target.name + ' ' + Date.now();
      await student.getByLabel('讨论内容').fill(comment);
      const posted = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/classes/' + ids.classId + '/comments');
      await student.getByRole('button', { name: '发布讨论' }).click();
      assert.ok((await posted).ok(), 'Posting a lesson discussion must succeed.');
      await student.locator('article.comment').filter({ hasText: comment }).waitFor({ state: 'visible' });
      await layout(student, 'student lesson and discussion');
      await student.getByRole('button', { name: '← 全部集合' }).click();
      await student.locator('.class-card').filter({ hasText: names.resourceName }).click();
      await student.getByRole('button', { name: names.pdfTitle, exact: true }).click();
      await student.waitForFunction(() => document.querySelector('input[aria-label="文档页码"]')?.getAttribute('max') === '2', null, { timeout: 20000 });
      await student.locator('.pdf-viewer canvas[aria-label="第 1 页"]').waitFor({ state: 'visible' });
      await student.getByRole('button', { name: '下一页' }).click();
      assert.equal(await student.getByLabel('文档页码').inputValue(), '2');
      const pdfTools=student.getByRole('group',{name:'文档阅读工具',exact:true});
      const morePdf=pdfTools.getByRole('button',{name:'更多文档工具',exact:true});
      const closePdfTool=student.getByRole('button',{name:'关闭文档工具',exact:true});
      if(await morePdf.isVisible())await morePdf.click();
      await student.getByRole('button',{name:'查看本页文本',exact:true}).click();
      await student.waitForFunction(() => document.querySelector('.pdf-text p')?.textContent?.includes('SmartCourse PDF.js Second Page Check'), null, { timeout: 15000 });
      await closePdfTool.click();
      await layout(student, 'student PDF preview');
      if (target.name === 'desktop-chromium') {
        const viewport = student.viewportSize();
        try {
          await student.setViewportSize({ width: 320, height: 720 });
          await student.waitForFunction(() => {
            const toolbar = document.querySelector('.document-toolbar');
            if (!toolbar) return false;
            const bounds = toolbar.getBoundingClientRect();
            const controls = Array.from(toolbar.querySelectorAll('button,input,select'));
            const buttons = toolbar.querySelectorAll('.document-toolbar-pagination button');
            const present = toolbar.querySelectorAll('.document-toolbar-presentation button[aria-label="放映"]:not(:disabled)');
            const slideButton = present[0]?.getBoundingClientRect();
            return bounds.width > 0 && controls.length === 5 && present.length === 1 &&
              slideButton.width >= 44 && slideButton.height >= 44 && toolbar.querySelectorAll('.document-toolbar-zoom').length === 0 &&
              controls.every(control => {
                const rect = control.getBoundingClientRect();
                return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
              }) && buttons.length === 2 &&
              Math.abs(buttons[0].getBoundingClientRect().top - buttons[1].getBoundingClientRect().top) <= 1;
          });
          await morePdf.click();
          const foldedZoom=student.getByRole('group',{name:'调整显示比例',exact:true});
          assert.equal(await foldedZoom.locator('button,select').count(),4);
          for(const control of await foldedZoom.locator('button,select').all()){
            const bounds=await control.boundingBox();assert(bounds&&bounds.width>=44&&bounds.height>=44);
          }
          await student.keyboard.press('Escape');
          await closePdfTool.waitFor({state:'hidden'});
          assert(await morePdf.evaluate(e=>e===document.activeElement));
          for (const width of [320, 360, 390, 412]) {
            await student.setViewportSize({ width, height: 720 });
            await student.evaluate(async()=>{await document.fonts.ready;});
            await student.waitForFunction(() => {
              const input = document.querySelector('.document-toolbar-pagination input');
              const pagination = document.querySelector('.document-toolbar-pagination');
              if (!input || !pagination) return false;
              const style = getComputedStyle(input);
              const context = document.createElement('canvas').getContext('2d');
              context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
              const available = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
              const buttons = Array.from(pagination.querySelectorAll('button'));
              return available >= context.measureText('9999').width &&
                pagination.scrollWidth <= pagination.clientWidth + 1 &&
                Math.abs(buttons[0].getBoundingClientRect().top - buttons[1].getBoundingClientRect().top) <= 1;
            }).catch(async error=>{
              const geometry=await student.evaluate(()=>{
                const input=document.querySelector('.document-toolbar-pagination input'),pagination=document.querySelector('.document-toolbar-pagination');
                const style=getComputedStyle(input),context=document.createElement('canvas').getContext('2d');
                context.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
                return {inputWidth:input.clientWidth,paddingLeft:style.paddingLeft,paddingRight:style.paddingRight,digitWidth:context.measureText('9999').width,paginationWidth:pagination.clientWidth,scrollWidth:pagination.scrollWidth,buttons:[...pagination.querySelectorAll('button')].map(b=>({top:b.getBoundingClientRect().top,width:b.getBoundingClientRect().width}))};
              });
              throw new Error(width+'px PDF pagination geometry: '+JSON.stringify(geometry),{cause:error});
            });
            checks.push({ name: width + 'px PDF page field fits four digits and navigation buttons align', passed: true });
          }
        } finally {
          if (viewport) await student.setViewportSize(viewport);
        }
      }
      await selectTab(student, '作业与考试');
      const homework = student.locator('.panel').filter({ hasText: names.homeworkName });
      await homework.getByRole('button', { name: '我的作答' }).click();
      await student.getByRole('button', { name: '查看作答' }).first().click();
      await student.locator('.java-answer .shared-code-editor').scrollIntoViewIfNeeded();
      await student.locator(target.mobile ? '.cm-content' : '.monaco-editor').waitFor({ state: 'visible', timeout: 25000 });
      const studentCode=student.locator('.java-answer .shared-code-editor');
      assert.equal(await studentCode.getAttribute('data-code-editor-engine'),target.mobile?'codemirror':'monaco');
      if(target.mobile)assert.equal(await studentCode.locator('.cm-content').getAttribute('contenteditable'),'false');
      else assert.ok(await studentCode.locator('.monaco-editor').count()===1);
      await layout(student, 'student Java editor');
      await student.goto(config.origin);
      await openClass(student);
      await selectTab(student, '作业与考试');
      const lab = student.locator('.panel').filter({ hasText: names.labName });
      const started = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/assessments/' + ids.labId + '/start');
      await lab.getByRole('button', { name: '开始或继续作答' }).click();
      const startedResponse = await started;
      assert.ok(startedResponse.ok());
      const attemptId = (await startedResponse.json()).attempt_id;
      assert.ok(attemptId);
      const answer = 'Compatibility exercise on ' + target.name;
      await student.getByLabel('第 1 题答案').fill(answer);
      const saved = student.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/v1/attempts/' + attemptId + '/answers' && response.ok());
      await student.getByRole('button', { name: '保存答案' }).click();
      await saved;
      await student.goto(config.origin);
      await openClass(student);
      await selectTab(student, '作业与考试');
      await student.locator('.panel').filter({ hasText: names.labName }).getByRole('button', { name: '开始或继续作答' }).click();
      const restored = student.getByLabel('第 1 题答案');
      await restored.waitFor({ state: 'visible' });
      assert.equal(await restored.inputValue(), answer);
      const submitted = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/attempts/' + attemptId + '/submit');
      await student.getByRole('button', { name: '提交作答' }).click();
      await student.getByRole('dialog',{name:'提交本次作答'}).getByRole('button',{name:'确认提交'}).click();
      assert.ok((await submitted).ok());
      await student.getByText('作答已提交', { exact: true }).waitFor({ state: 'visible' });
      await layout(student, 'student save, resume and submit');
      await student.context().close();

      const admin = await rolePage('admin');
      await clickNav(admin, /系统管理/);
      await admin.getByRole('heading', { name: '系统管理', exact: true }).waitFor({ state: 'visible' });
      const adminMenu=admin.getByLabel('系统管理页面',{exact:true});
      const selectAdmin=async name=>{
        if(await adminMenu.isVisible())await adminMenu.selectOption({label:name});
        else await admin.getByRole('tab',{name,exact:true}).click();
      };
      await selectAdmin('运行概览');
      await admin.getByRole('heading',{name:'系统运行概览',exact:true}).waitFor();
      await layout(admin,'administrator overview');
      if(await adminMenu.isVisible()){
        assert.ok(await adminMenu.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'administrator menu fits');
      }else assert.ok(await admin.getByRole('tablist').first().evaluate(el=>el.scrollWidth<=el.clientWidth+1),'all administration tabs fit');
      await selectAdmin('AI 服务');
      await admin.getByLabel('模型名称').waitFor({ state: 'visible' });
      await layout(admin, 'administrator settings');
      await selectAdmin('运行配置');
      await admin.locator('#runtime-CAS_URL').waitFor({state:'visible'});
      await layout(admin,'administrator runtime configuration');
      await selectAdmin('文件存储');
      await admin.getByRole('heading',{name:'文件存储',exact:true}).waitFor();
      await layout(admin,'administrator storage');
      await admin.context().close();
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
      results.push({ target: target.name, passed: true, checks });
    } catch (error) {
      results.push({ target: target.name, passed: false, checks, error: error.stack || String(error), consoleErrors, pageErrors });
    } finally {
      if (browser) await browser.close();
    }
  }
  const report = { passed: results.every(result => result.passed), results };
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  fs.writeFileSync(resultPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
