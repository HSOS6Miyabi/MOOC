import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');

const origin = process.env.SMARTCOURSE_UI_ORIGIN || 'http://127.0.0.1:5174';
const outputDirectory = path.resolve(process.env.SMARTCOURSE_VISUAL_DIR || path.join(__dirname, '..', '..', 'tests', '.local', 'ui-startup-qa-20261211'));

async function discoverStartupAssets(context) {
  const response = await context.request.get(origin, { timeout: 15000 });
  if (!response.ok()) throw new Error(`UI origin returned HTTP ${response.status()}`);
  const html = await response.text();
  const moduleSources = Array.from(html.matchAll(/<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["']([^"']+)["'])[^>]*>/gi), match => match[1]);
  const appModule = moduleSources.find(source => new URL(source, origin).pathname === '/src/bootstrap.ts') ||
    moduleSources.filter(source => new URL(source, origin).pathname !== '/@vite/client').at(-1);
  const stylesheet = Array.from(html.matchAll(/<link\b(?=[^>]*\brel=["']stylesheet["'])(?=[^>]*\bhref=["']([^"']+)["'])[^>]*>/gi), match => match[1])[0];
  if (!appModule) throw new Error('Could not identify the application module script in index.html');
  const isViteDev = new URL(appModule, origin).pathname === '/src/bootstrap.ts';
  const cssSource = stylesheet || (isViteDev ? '/src/style.css' : null);
  if (!cssSource) throw new Error('Could not identify the application stylesheet in index.html');
  return {
    mode: isViteDev ? 'vite-dev' : 'static-release',
    bootstrapPath: new URL(appModule, origin).pathname,
    stylesheetPath: new URL(cssSource, origin).pathname
  };
}

async function run(page, startupAssets) {
  const screenshots = [];
  const pageErrors = [];
  const httpErrors = [];
  const customBranding = {
    name: '首屏检查平台',
    short_name: '首屏检查平台',
    browser_title: '首屏检查平台',
    description: '浏览器首屏视觉检查',
    login_background_color: '#112d43',
    login_accent_color: '#68a1e6'
  };

  function createGate() {
    let release;
    let arrive;
    const promise = new Promise(resolve => { release = resolve; });
    const reached = new Promise(resolve => { arrive = resolve; });
    return { promise, reached, release, arrive };
  }

  function createApiGates() {
    return { branding: createGate(), options: createGate(), me: createGate() };
  }

  async function waitForGate(gate) {
    gate.arrive();
    await gate.promise;
  }

  function installApiRoutes(target, state) {
    target.on('pageerror', error => pageErrors.push(error.message));
    target.on('response', response => {
      if (response.status() >= 400) {
        httpErrors.push({ status: response.status(), path: new URL(response.url()).pathname });
      }
    });
    target.route('**/api/v1/**', async route => {
      const requestUrl = new URL(route.request().url());
      const pathname = requestUrl.pathname;
      const json = (status, body) => route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body)
      });
      if (pathname === '/api/v1/auth/branding') {
        if (state.gates?.branding) await waitForGate(state.gates.branding);
        return json(200, customBranding);
      }
      if (pathname === '/api/v1/auth/options') {
        if (state.gates?.options) await waitForGate(state.gates.options);
        return json(200, { cas: false, ldap: false, local: true, providers: [] });
      }
      if (pathname === '/api/v1/me') {
        if (state.gates?.me) await waitForGate(state.gates.me);
        if (!state.authenticated) return json(401, { error: '未登录' });
        return json(200, {
          user: {
            id: 'surface-qa-user',
            username: 'surface-qa',
            display_name: '首屏检查用户',
            platform_role: 'student'
          }
        });
      }
      if (pathname === '/api/v1/classes') return json(200, { items: [] });
      if (pathname === '/api/v1/features') {
        return json(200, { modules: [] });
      }
      if (pathname === '/api/v1/access-events') {
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: ready\ndata: {}\n\n'
        });
      }
      return json(200, { items: [], configured: false, enabled: false });
    });
  }

  async function waitForAll(gates) {
    await Promise.race([
      Promise.all(Object.values(gates).map(gate => gate.reached)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for branding, auth options, or /me requests')), 15000))
    ]);
  }

  async function surface(target) {
    return target.evaluate(() => {
      const root = document.documentElement;
      const body = document.body;
      const style = getComputedStyle(root);
      return {
        title: document.title,
        rootBackground: style.backgroundColor,
        bodyBackground: getComputedStyle(body).backgroundColor,
        pageBackground: style.getPropertyValue('--page-background').trim(),
        pageForeground: style.getPropertyValue('--page-foreground').trim(),
        colorScheme: style.colorScheme,
        themeColor: document.querySelector('meta[name="theme-color"]')?.content ?? null,
        startupText: document.querySelector('#root')?.textContent?.trim().replace(/\s+/g, ' ') ?? ''
      };
    });
  }

  async function saveScreenshot(target, name) {
    const screenshotPath = path.join(outputDirectory, `${name}.png`);
    await target.screenshot({ path: screenshotPath, animations: 'disabled' });
    screenshots.push(path.relative(process.cwd(), screenshotPath));
  }

  async function installStartupGates(target, state) {
    state.bootstrap = createGate();
    state.css = createGate();
    target.route('**/*', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === startupAssets.bootstrapPath) {
        await waitForGate(state.bootstrap);
      }
      else if (pathname === startupAssets.stylesheetPath) {
        await waitForGate(state.css);
      }
      await route.continue();
    });
  }

  const report = {
    browser: 'Chrome via Playwright Node CLI',
    origin,
    startup_assets: startupAssets,
    scenarios: {},
    title_viewports: [],
    screenshots,
    page_errors: pageErrors,
    http_error_responses: httpErrors
  };

  const home = page;
  const homeState = { authenticated: false, gates: createApiGates() };
  await home.setViewportSize({ width: 1440, height: 1000 });
  await installStartupGates(home, homeState);
  installApiRoutes(home, homeState);
  const homeResponse = await home.goto(`${origin}/`, { waitUntil: 'commit' });
  report.csp_header = homeResponse?.headers()['content-security-policy'] ?? null;
  await home.locator('#startup-title').waitFor();
  report.scenarios.home_html = await surface(home);
  await saveScreenshot(home, 'home-html-before-bootstrap');

  homeState.bootstrap.release();
  await homeState.css.reached;
  report.scenarios.home_css_loading = await surface(home);
  await saveScreenshot(home, 'home-css-loading');

  homeState.css.release();
  await waitForAll(homeState.gates);
  report.scenarios.home_auth_loading = await surface(home);
  await saveScreenshot(home, 'home-auth-loading');
  for (const gate of Object.values(homeState.gates)) gate.release();
  await home.locator('.landing-hero').waitFor({ timeout: 20000 });
  report.scenarios.home_complete = await surface(home);
  report.scenarios.home_complete.hero_visible = await home.locator('.landing-hero').isVisible();
  await saveScreenshot(home, 'home-complete');

  const login = await home.context().newPage();
  const loginState = { authenticated: false, gates: createApiGates() };
  await login.setViewportSize({ width: 1440, height: 1000 });
  await installStartupGates(login, loginState);
  installApiRoutes(login, loginState);
  await login.goto(`${origin}/login`, { waitUntil: 'commit' });
  await login.locator('#startup-title').waitFor();
  report.scenarios.login_html = await surface(login);
  await saveScreenshot(login, 'login-html-before-bootstrap');
  loginState.bootstrap.release();
  await loginState.css.reached;
  report.scenarios.login_css_loading = await surface(login);
  await saveScreenshot(login, 'login-css-loading');
  loginState.css.release();
  await waitForAll(loginState.gates);
  report.scenarios.login_auth_loading = await surface(login);
  await saveScreenshot(login, 'login-auth-loading');
  for (const gate of Object.values(loginState.gates)) gate.release();
  await login.locator('.login-panel').waitFor({ timeout: 20000 });
  report.scenarios.login_complete = await surface(login);
  report.scenarios.login_complete.panel_background = await login.locator('.login-panel').evaluate(el => getComputedStyle(el).backgroundColor);
  await saveScreenshot(login, 'login-complete');

  const authenticated = await home.context().newPage();
  const authenticatedState = { authenticated: true, gates: createApiGates() };
  await authenticated.setViewportSize({ width: 1440, height: 1000 });
  await authenticated.addInitScript(() => {
    sessionStorage.setItem('smartcourse.surface.home', JSON.stringify({
      background: '#f6f8fc', foreground: '#182b43', scheme: 'light'
    }));
  });
  await installStartupGates(authenticated, authenticatedState);
  installApiRoutes(authenticated, authenticatedState);
  await authenticated.goto(`${origin}/`, { waitUntil: 'commit' });
  await authenticated.locator('#startup-title').waitFor();
  report.scenarios.authenticated_refresh_html = await surface(authenticated);
  await saveScreenshot(authenticated, 'authenticated-refresh-html');
  authenticatedState.bootstrap.release();
  await authenticatedState.css.reached;
  report.scenarios.authenticated_refresh_css_loading = await surface(authenticated);
  authenticatedState.css.release();
  await waitForAll(authenticatedState.gates);
  report.scenarios.authenticated_refresh_auth_loading = await surface(authenticated);
  for (const gate of Object.values(authenticatedState.gates)) gate.release();
  await authenticated.locator('.shell').waitFor({ timeout: 20000 });
  report.scenarios.authenticated_complete = await surface(authenticated);
  await saveScreenshot(authenticated, 'authenticated-complete');

  authenticatedState.gates = createApiGates();
  await authenticated.reload({ waitUntil: 'commit' });
  await authenticated.locator('#startup-title').waitFor();
  report.scenarios.authenticated_reload_html = await surface(authenticated);
  await saveScreenshot(authenticated, 'authenticated-reload-html');
  await waitForAll(authenticatedState.gates);
  report.scenarios.authenticated_reload_auth_loading = await surface(authenticated);
  for (const gate of Object.values(authenticatedState.gates)) gate.release();
  await authenticated.locator('.shell').waitFor({ timeout: 20000 });
  report.scenarios.authenticated_reload_complete = await surface(authenticated);
  await saveScreenshot(authenticated, 'authenticated-reload-complete');

  const noStorage = await home.context().newPage();
  const noStorageState = { authenticated: false, gates: null };
  await noStorage.setViewportSize({ width: 390, height: 844 });
  await noStorage.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('sessionStorage is unavailable', 'SecurityError'); }
    });
  });
  installApiRoutes(noStorage, noStorageState);
  await noStorage.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await noStorage.locator('.landing-hero').waitFor({ timeout: 20000 });
  report.scenarios.session_storage_unavailable = await surface(noStorage);
  report.scenarios.session_storage_unavailable.hero_visible = await noStorage.locator('.landing-hero').isVisible();
  await saveScreenshot(noStorage, 'session-storage-unavailable');

  await home.locator('#knowledge').scrollIntoViewIfNeeded();
  for (const width of [320, 390, 539, 768, 1024, 1440]) {
    await home.setViewportSize({ width, height: 1000 });
    await home.locator('#knowledge').scrollIntoViewIfNeeded();
    const measurement = await home.evaluate(() => {
      const flow = document.querySelector('#knowledge .hs-network-flow');
      const copy = document.querySelector('#knowledge .hs-network-copy');
      const heading = flow?.closest('h2');
      const flowStyle = flow ? getComputedStyle(flow) : null;
      const groups = flow ? Array.from(flow.querySelectorAll(':scope > span')) : [];
      const groupRects = groups.map(group => {
        const rects = Array.from(group.getClientRects()).map(rect => ({
          x: Math.round(rect.x * 10) / 10,
          y: Math.round(rect.y * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          right: Math.round(rect.right * 10) / 10
        }));
        return { text: group.textContent, rects };
      });
      const headingRect = heading?.getBoundingClientRect();
      const copyRect = copy?.getBoundingClientRect();
      return {
        viewport: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        headingWidth: headingRect ? Math.round(headingRect.width * 10) / 10 : null,
        headingRight: headingRect ? Math.round(headingRect.right * 10) / 10 : null,
        copyRight: copyRect ? Math.round(copyRect.right * 10) / 10 : null,
        fontSize: heading ? parseFloat(getComputedStyle(heading).fontSize) : null,
        gradient: flowStyle?.backgroundImage ?? null,
        backgroundClip: flowStyle?.backgroundClip ?? null,
        color: flowStyle?.color ?? null,
        groups: groupRects
      };
    });
    await home.evaluate(() => {
      const heading = document.querySelector('#knowledge .hs-network-copy h2');
      if (!heading) return;
      const top = heading.getBoundingClientRect().top + window.scrollY - 125;
      window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    });
    await home.screenshot({
      path: path.join(outputDirectory, `knowledge-title-${width}.png`),
      animations: 'disabled'
    });
    screenshots.push(path.relative(process.cwd(), path.join(outputDirectory, `knowledge-title-${width}.png`)));
    report.title_viewports.push(measurement);
  }

  report.page_errors = pageErrors;
  report.http_error_responses = httpErrors;
  report.checks = {
    home_first_paint_dark: report.scenarios.home_html.rootBackground === 'rgb(7, 17, 31)',
    home_css_loading_dark: report.scenarios.home_css_loading.rootBackground === 'rgb(7, 17, 31)',
    home_auth_loading_dark: report.scenarios.home_auth_loading.rootBackground === 'rgb(7, 17, 31)',
    home_complete_dark: report.scenarios.home_complete.rootBackground === 'rgb(7, 17, 31)',
    login_html_fallback_dark: report.scenarios.login_html.rootBackground === 'rgb(16, 30, 47)',
    login_auth_loading_dark: report.scenarios.login_auth_loading.rootBackground === 'rgb(16, 30, 47)',
    login_complete_uses_brand_color: report.scenarios.login_complete.rootBackground === 'rgb(17, 45, 67)',
    authenticated_refresh_remains_light: report.scenarios.authenticated_refresh_html.rootBackground === 'rgb(246, 248, 252)',
    authenticated_reload_remains_light: report.scenarios.authenticated_reload_html.rootBackground === 'rgb(246, 248, 252)',
    session_storage_unavailable_loads: report.scenarios.session_storage_unavailable.hero_visible,
    no_page_errors: pageErrors.length === 0,
    no_unexpected_http_errors: httpErrors.every(item => item.status === 401 && item.path === '/api/v1/me'),
    all_viewports_fit: report.title_viewports.every(item => !item.horizontalOverflow && item.headingRight <= item.copyRight + 1),
    final_title_group_not_orphaned: report.title_viewports.every(item => {
      const finalGroup = item.groups.at(-1);
      return finalGroup?.text === '之间流动。' && finalGroup.rects.length === 1 && finalGroup.rects[0].width >= item.fontSize * 2;
    }),
    title_uses_gradient_clip: report.title_viewports.every(item => item.gradient?.includes('linear-gradient') && item.backgroundClip === 'text')
  };
  report.passed = Object.values(report.checks).every(Boolean);
  return report;
}

(async () => {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const browserOptions = { headless: true };
  if (process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE) browserOptions.executablePath = process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE;
  else browserOptions.channel = 'chrome';
  const browser = await chromium.launch(browserOptions);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const startupAssets = await discoverStartupAssets(context);
    const page = await context.newPage();
    const report = await run(page, startupAssets);
    report.report_path = path.relative(process.cwd(), path.join(outputDirectory, 'report.json'));
    fs.writeFileSync(path.join(outputDirectory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      passed: report.passed,
      checks: report.checks,
      http_error_responses: report.http_error_responses,
      csp_header: report.csp_header,
      title_viewports: report.title_viewports.map(item => ({
        viewport: item.viewport,
        scroll_width: item.scrollWidth,
        overflow: item.horizontalOverflow,
        groups: item.groups.map(group => ({ text: group.text, y: group.rects[0]?.y, width: group.rects[0]?.width })),
        background_clip: item.backgroundClip
      })),
      screenshots: report.screenshots,
      report_path: report.report_path
    }, null, 2));
    if (!report.passed) process.exitCode = 1;
    await context.close();
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
