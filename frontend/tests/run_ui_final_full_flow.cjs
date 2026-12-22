'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createCapture } = require('./visual_capture.cjs');

function loadPlaywright() {
  const configured = process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE;
  if (configured) return require(configured);
  try {
    return require('playwright');
  } catch {
    const npmCache = path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx');
    if (fs.existsSync(npmCache)) {
      const candidates = fs.readdirSync(npmCache, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(npmCache, entry.name, 'node_modules', 'playwright'))
        .filter(candidate => fs.existsSync(path.join(candidate, 'package.json')));
      for (const candidate of candidates) {
        try {
          return require(candidate);
        } catch {
          // Continue searching the local npm package cache.
        }
      }
    }
    throw new Error('Playwright was not found. Set SMARTCOURSE_PLAYWRIGHT_PACKAGE to its package directory.');
  }
}

function findChromiumExecutable() {
  if (process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE) {
    return process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE;
  }
  const browserRoot = process.env.PLAYWRIGHT_BROWSERS_PATH ||
    path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  if (!fs.existsSync(browserRoot)) return undefined;
  const candidates = fs.readdirSync(browserRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('chromium-'))
    .map(entry => path.join(browserRoot, entry.name, 'chrome-win64', 'chrome.exe'))
    .filter(candidate => fs.existsSync(candidate));
  return candidates[0];
}

async function main() {
  execFileSync(process.execPath, ['--experimental-strip-types', '--test', path.join(__dirname, 'learning_events.test.mjs')], { stdio: 'inherit' });
  const workspaceRoot = path.resolve(__dirname, '..', '..');
  const configPath = process.env.SMARTCOURSE_UI_CONFIG ||
    path.join(workspaceRoot, '.local', 'ui-final-e2e-session.json');
  const resultPath = process.env.SMARTCOURSE_UI_RESULT ||
    path.join(__dirname, 'results', 'ui-final-full-flow-local.json');
  if (!fs.existsSync(configPath)) throw new Error('UI session config was not found at ' + configPath);

  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (!config.origin || !config.users || !config.users.teacher || !config.users.student || !config.users.admin) {
    throw new Error('UI session config is missing an origin or role sessions.');
  }


  let videoFixtureDirectory;
  const cleanVideoFixture=()=>{
    if(!videoFixtureDirectory)return;
    for (const name of ['synthetic-source.mp4','actual-encoded-output.webm']) { const file=path.join(videoFixtureDirectory,name);if(fs.existsSync(file))fs.unlinkSync(file); }
    fs.rmdirSync(videoFixtureDirectory);
  };
  const probe=filename=>JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height','-of','json',filename],{encoding:'utf8'})).streams[0];
  if (process.env.SMARTCOURSE_REAL_VIDEO_CHAIN === '1') {
    if (new URL(config.origin).origin !== 'http://localhost:5174' ||
        !/^it-ui-e2e-teacher-[a-f0-9]{8}$/.test(config.users.teacher.username) ||
        !/^it-ui-e2e-student-[a-f0-9]{8}$/.test(config.users.student.username) ||
        process.env.SMARTCOURSE_DISPOSABLE_MEDIA_WORKER !== '1') {
      throw new Error('Real video chain requires dedicated disposable DB/storage, a real same-store media worker and scoped loopback synthetic identities.');
    }
    // Fail before browser/state changes if fixture tools are unavailable.
    execFileSync('ffmpeg',['-version'],{stdio:'ignore'});
    execFileSync('ffprobe',['-version'],{stdio:'ignore'});
    videoFixtureDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'sc-real-video-'));
    config.realVideoFixturePath=path.join(videoFixtureDirectory,'synthetic-source.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=24:duration=8','-c:v','mpeg4','-q:v','5',config.realVideoFixturePath],{stdio:'ignore'});
    if(probe(config.realVideoFixturePath)?.codec_name!=='mpeg4')throw new Error('Synthetic input must be MPEG4, distinct from the target VP9.');
  } else {
    delete config.realVideoFixturePath;
  }
  const verifyEncodedBytes=videoFixtureDirectory ? bytes=>{
    const encoded=path.join(videoFixtureDirectory,'actual-encoded-output.webm');
    fs.writeFileSync(encoded,bytes,{flag:'wx'});
    const {codec_name,width,height}=probe(encoded);
    return {codec:codec_name,width,height};
  } : undefined;

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless: true, executablePath: findChromiumExecutable() });
  let result;
  let failure;
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(20000);
    await page.goto(config.origin, { waitUntil: 'domcontentloaded' });
    await page.evaluate(value => { window.name = value; }, JSON.stringify(config));
    const source = fs.readFileSync(path.join(__dirname, 'ui_final_full_flow.js'), 'utf8');
    const runFlow = new Function('return (' + source + ')')();
    const captureDiagnostic = async (failedPage, name) => {
      const root=process.env.SMARTCOURSE_VISUAL_DIR;
      if(!root)return;
      const directory=path.join(root,'workflow-diagnostics');
      fs.mkdirSync(directory,{recursive:true});
      // Only the CI fixture viewport; redact editable source/input contents.
      await failedPage.screenshot({
        path:path.join(directory,name+'.png'),timeout:5000,animations:'disabled',
        mask:[failedPage.locator('input,textarea,[contenteditable="true"],.monaco-editor .view-lines,.cm-editor .cm-content,.mdxeditor-rich-text-editor')]
      });
      console.log('DEPENDENCY_EDITOR_DIAGNOSTIC_SCREENSHOT '+name+'.png');
    };
    result = await runFlow(page, createCapture('workflow'), captureDiagnostic, verifyEncodedBytes);
    if (result && result.passed) {
      execFileSync('pwsh', [
        '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'setup_ui_final_e2e.ps1'),
        '-ConfigPath', path.resolve(configPath), '-RefreshTeacherSession'
      ], { stdio: 'inherit' });
    }
  } catch (error) {
    failure = error;
  } finally {
    await browser.close();
    cleanVideoFixture();
  }

  const report = failure
    ? { passed: false, error: String(failure.message || failure), stack: failure.stack || null }
    : result;
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  fs.writeFileSync(resultPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({
    passed: !failure && Boolean(result && result.passed),
    assertions: result && result.assertions ? result.assertions.length : null,
    fixtureNames: result && result.fixtureNames ? result.fixtureNames : null,
    ids: result && result.ids ? result.ids : null,
    resultPath
  }, null, 2));
  if (failure) {
    console.error(String(failure.message || failure));
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
