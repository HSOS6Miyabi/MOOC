'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadPlaywright() {
  const configured = process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE;
  if (configured) return require(configured);
  try { return require('playwright'); }
  catch { throw new Error('Playwright was not found. Set SMARTCOURSE_PLAYWRIGHT_PACKAGE.'); }
}

async function main() {
  const root = path.resolve(__dirname, '..', '..');
  const configPath = process.env.SMARTCOURSE_UI_CONFIG || path.join(root, '.local', 'ui-final-e2e-session.json');
  const resultPath = process.env.SMARTCOURSE_COMPAT_RESULT || path.join(root, '.local', 'ui-browser-compatibility.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const pw = loadPlaywright();
  const targets = [
    { name: 'desktop-chrome', engine: 'chromium', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-edge', engine: 'chromium', launch: { channel: 'msedge' }, options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-firefox', engine: 'firefox', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'desktop-webkit', engine: 'webkit', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'android-chrome', engine: 'chromium', options: pw.devices['Pixel 7'] || { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } },
    { name: 'ios-safari', engine: 'webkit', options: pw.devices['iPhone 15'] || { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } },
  ];
  const results = [];
  for (const target of targets) {
    const browser = await pw[target.engine].launch({ headless: true, ...(target.launch || {}) });
    const consoleErrors = [];
    const pageErrors = [];
    try {
      const context = await browser.newContext(target.options);
      await context.addCookies([{
        name: 'smartcourse_session',
        value: config.users.teacher.session,
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax'
      }]);
      const page = await context.newPage();
      page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.goto(config.origin, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(async () => {
        try {
          const response = await fetch('/api/v1/me');
          return response.ok && Boolean((await response.json()).user);
        } catch { return false; }
      }, null, { timeout: 15000 });
      const state = await page.evaluate(async () => {
        const me = await (await fetch('/api/v1/me')).json();
        return {
          role: me.user?.platform_role,
          bodyText: document.body.innerText,
          viewportWidth: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          shell: Boolean(document.querySelector('.shell')),
        };
      });
      const passed = state.role === 'teacher' && state.shell &&
        state.bodyText.includes('SmartCourse') &&
        state.documentWidth <= state.viewportWidth + 1 &&
        consoleErrors.length === 0 && pageErrors.length === 0;
      results.push({ target: target.name, passed, state, consoleErrors, pageErrors });
      await context.close();
    } catch (error) {
      results.push({ target: target.name, passed: false, error: error.stack || String(error), consoleErrors, pageErrors });
    } finally {
      await browser.close();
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
