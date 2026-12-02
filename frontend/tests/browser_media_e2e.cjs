'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function loadPlaywright() {
  const configured = process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE;
  if (configured) return require(configured);
  try { return require('playwright'); } catch {}
  const npmCache = path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx');
  if (fs.existsSync(npmCache)) {
    for (const entry of fs.readdirSync(npmCache, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(npmCache, entry.name, 'node_modules', 'playwright');
      if (!fs.existsSync(path.join(candidate, 'package.json'))) continue;
      try { return require(candidate); } catch {}
    }
  }
  throw new Error('Playwright was not found. Set SMARTCOURSE_PLAYWRIGHT_PACKAGE to its package directory.');
}

function assert(condition, message, details) {
  if (!condition) throw new Error(message + (details === undefined ? '' : ' ' + JSON.stringify(details)));
}

function createInput(file) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '3', '-shortest',
    '-c:v', 'libvpx', '-b:v', '300k', '-pix_fmt', 'yuv420p',
    '-c:a', 'libopus', '-b:a', '64k',
    file,
  ], { stdio: 'inherit' });
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate',
    '-of', 'json', file,
  ], { encoding: 'utf8' }));
}

function rate(value) {
  const parts = String(value || '').split('/').map(Number);
  return parts.length === 2 && parts[1] ? parts[0] / parts[1] : Number(value);
}

async function main() {
  const origin = process.env.SMARTCOURSE_UI_ORIGIN || 'http://localhost:5174';
  const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN || 'smartcourse-development-admin-token-2026';
  const resultPath = process.env.SMARTCOURSE_BROWSER_MEDIA_RESULT ||
    path.resolve(__dirname, '..', '..', '.local', 'browser-media-e2e.json');
  const inputPath = path.join(os.tmpdir(), 'smartcourse-browser-media-' + process.pid + '-input.webm');
  const outputPath = path.join(os.tmpdir(), 'smartcourse-browser-media-' + process.pid + '-output.webm');
  const result = { origin, assertions: [], browser: {}, upload: {}, encoding: {} };
  const check = (name, condition, details) => {
    result.assertions.push({ name, passed: Boolean(condition), details: details ?? null });
    assert(condition, name, details);
  };

  createInput(inputPath);
  const inputBase64 = fs.readFileSync(inputPath).toString('base64');
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const libraryRequests = [];
    context.on('request', request => {
      if (request.url().toLowerCase().includes('mediabunny')) libraryRequests.push(request.url());
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });

    const login = await page.evaluate(async token => {
      const response = await fetch('/api/v1/auth/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      return { status: response.status, body: await response.text() };
    }, adminToken);
    check('administrator login succeeds for browser media checks', login.status === 200, login);

    const libraryRequestsBeforeEncoding = libraryRequests.length;
    const encoded = await page.evaluate(async payload => {
      const module = await import('/src/lib/browserEncoding.ts');
      const qualityProfile = module.browserVp9Profile(31, 4);
      const fastProfile = module.browserVp9Profile(31, 0);
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      const file = new File([bytes], 'browser-input.webm', { type: 'video/webm', lastModified: 1700000000000 });
      const progress = [];
      const output = await module.encodeVideo(file, 31, 4, value => progress.push(value), new AbortController().signal);
      const outputBytes = new Uint8Array(await output.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < outputBytes.length; offset += 32768) {
        binary += String.fromCharCode(...outputBytes.subarray(offset, offset + 32768));
      }

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.src = URL.createObjectURL(output);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('encoded video did not become playable')), 15000);
        video.addEventListener('canplay', () => { clearTimeout(timer); resolve(); }, { once: true });
        video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('encoded video playback failed')); }, { once: true });
      });
      let playSucceeded = true;
      try {
        await video.play();
        await new Promise(resolve => setTimeout(resolve, 150));
      } catch {
        playSucceeded = false;
      }
      const playback = {
        readyState: video.readyState,
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
        playSucceeded,
        currentTime: video.currentTime,
      };
      video.pause();
      URL.revokeObjectURL(video.src);

      return {
        qualityProfile,
        fastProfile,
        progress,
        outputName: output.name,
        outputType: output.type,
        outputSize: output.size,
        outputBase64: btoa(binary),
        playback,
      };
    }, inputBase64);

    result.encoding = {
      qualityProfile: encoded.qualityProfile,
      fastProfile: encoded.fastProfile,
      libraryRequests: [...new Set(libraryRequests)],
      progress: encoded.progress,
      outputName: encoded.outputName,
      outputType: encoded.outputType,
      outputSize: encoded.outputSize,
      playback: encoded.playback,
    };
    check('browser VP9 applies the requested CRF and effort profile',
      encoded.qualityProfile.crf === 31 &&
      Math.abs(encoded.qualityProfile.quality - (1 - 31 / 63)) < 1e-12 &&
      encoded.qualityProfile.effort === 4 &&
      encoded.qualityProfile.hardwareAcceleration === 'prefer-software' &&
      encoded.fastProfile.effort === 0 &&
      encoded.fastProfile.hardwareAcceleration === 'prefer-hardware',
      { quality: encoded.qualityProfile, fast: encoded.fastProfile });
    check('browser encoding library is loaded only when encoding starts',
      libraryRequestsBeforeEncoding === 0 && result.encoding.libraryRequests.length > 0,
      { before: libraryRequestsBeforeEncoding, requests: result.encoding.libraryRequests });
    check('browser encoding reports progress through completion',
      encoded.progress.length >= 2 && encoded.progress[0] === 0 && encoded.progress.at(-1) === 100,
      encoded.progress);

    fs.writeFileSync(outputPath, Buffer.from(encoded.outputBase64, 'base64'));
    const metadata = probe(outputPath);
    const videoStream = metadata.streams?.find(stream => stream.codec_type === 'video');
    const audioStream = metadata.streams?.find(stream => stream.codec_type === 'audio');
    result.encoding.ffprobe = metadata.streams;
    const fps = rate(videoStream?.avg_frame_rate || videoStream?.r_frame_rate);
    check('browser output is VP9/Opus with the source dimensions and frame rate',
      videoStream?.codec_name === 'vp9' &&
      videoStream.width === 160 &&
      videoStream.height === 90 &&
      Math.abs(fps - 24) < 0.01 &&
      audioStream?.codec_name === 'opus',
      metadata.streams);
    check('Chromium can decode and play the encoded WebM output',
      encoded.playback.readyState >= 3 &&
      encoded.playback.duration > 0 &&
      encoded.playback.width === 160 &&
      encoded.playback.height === 90 &&
      encoded.playback.playSucceeded,
      encoded.playback);

    const cancelledEncoding = await page.evaluate(async payload => {
      const { encodeVideo } = await import('/src/lib/browserEncoding.ts');
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      const file = new File([bytes], 'cancel-input.webm', { type: 'video/webm' });
      const controller = new AbortController();
      let abortRequested = false;
      const work = encodeVideo(file, 31, 4, value => {
        if (!abortRequested && value > 0 && value < 100) {
          abortRequested = true;
          controller.abort();
        }
      }, controller.signal)
        .then(() => ({ cancelled: false, message: '', abortRequested }))
        .catch(error => ({ cancelled: true, message: String(error && error.message || error), abortRequested }));
      setTimeout(() => {
        if (!abortRequested) {
          abortRequested = true;
          controller.abort();
        }
      }, 100);
      return work;
    }, inputBase64);
    check('browser VP9 encoding can be cancelled',
      cancelledEncoding.cancelled && cancelledEncoding.message.includes('取消'),
      cancelledEncoding);

    const uploadChecks = await page.evaluate(async () => {
      const { upload } = await import('/src/lib/api.ts');
      const multipartFile = new File([new Uint8Array(19 * 1024 * 1024)], 'multipart-cancel.txt', {
        type: 'text/plain',
        lastModified: 1700000000001,
      });
      const multipartController = new AbortController();
      const originalFetch = globalThis.fetch.bind(globalThis);
      let multipartRequestSeen = false;
      globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        const promise = originalFetch(input, init);
        if (url.includes('/api/v1/assets')) {
          multipartRequestSeen = true;
          setTimeout(() => multipartController.abort(), 0);
        }
        return promise;
      };
      let multipartCancelled = false;
      let multipartMessage = '';
      try {
        await upload(multipartFile, false, () => {}, multipartController.signal);
      } catch (error) {
        multipartCancelled = multipartController.signal.aborted;
        multipartMessage = String(error && error.message || error);
      } finally {
        globalThis.fetch = originalFetch;
      }

      const chunkedFile = new File([new Uint8Array(20 * 1024 * 1024 + 1024)], 'resume-upload.mp4', {
        type: 'video/mp4',
        lastModified: 1700000000002,
      });
      const key = 'smartcourse-upload:' + JSON.stringify([chunkedFile.name, chunkedFile.size, chunkedFile.lastModified]);
      const firstController = new AbortController();
      const firstRequests = [];
      globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        firstRequests.push(url);
        if (/\/api\/v1\/uploads\/[^/]+\/chunks\/1(?:$|\?)/.test(url)) firstController.abort();
        return originalFetch(input, init);
      };
      let firstCancelled = false;
      try {
        await upload(chunkedFile, false, () => {}, firstController.signal);
      } catch {
        firstCancelled = firstController.signal.aborted;
      } finally {
        globalThis.fetch = originalFetch;
      }
      const savedUploadId = localStorage.getItem(key);

      const secondRequests = [];
      globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        secondRequests.push(url);
        return originalFetch(input, init);
      };
      let completed;
      try {
        completed = await upload(chunkedFile, false, () => {}, new AbortController().signal);
      } finally {
        globalThis.fetch = originalFetch;
      }

      const chunkPositions = urls => urls
        .map(url => /\/chunks\/(\d+)(?:$|\?)/.exec(url))
        .filter(Boolean)
        .map(match => Number(match[1]));
      return {
        multipartRequestSeen,
        multipartCancelled,
        multipartMessage,
        firstCancelled,
        savedUploadId,
        firstChunkPositions: chunkPositions(firstRequests),
        secondChunkPositions: chunkPositions(secondRequests),
        completed,
        keyRemoved: localStorage.getItem(key) === null,
      };
    });

    result.upload = uploadChecks;
    check('multipart upload can be cancelled while the request is in progress',
      uploadChecks.multipartRequestSeen && uploadChecks.multipartCancelled,
      uploadChecks);
    check('chunked upload keeps completed chunks after cancellation',
      uploadChecks.firstCancelled &&
      Boolean(uploadChecks.savedUploadId) &&
      uploadChecks.firstChunkPositions.includes(0) &&
      uploadChecks.firstChunkPositions.includes(1),
      uploadChecks);
    check('chunked upload resumes without retransmitting the completed first chunk',
      !uploadChecks.secondChunkPositions.includes(0) &&
      uploadChecks.secondChunkPositions.includes(1) &&
      uploadChecks.secondChunkPositions.includes(2) &&
      uploadChecks.completed?.id &&
      uploadChecks.keyRemoved,
      uploadChecks);

    result.browser.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
    check('browser test page is cross-origin isolated', result.browser.crossOriginIsolated === true, result.browser);
    result.passed = result.assertions.every(item => item.passed);
    await context.close();
  } finally {
    await browser.close();
    for (const file of [inputPath, outputPath]) {
      try { fs.unlinkSync(file); } catch {}
    }
  }

  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({ passed: result.passed, assertions: result.assertions.length, resultPath }, null, 2) + '\n');
}

main().catch(error => {
  const resultPath = process.env.SMARTCOURSE_BROWSER_MEDIA_RESULT ||
    path.resolve(__dirname, '..', '..', '.local', 'browser-media-e2e.json');
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  fs.writeFileSync(resultPath, JSON.stringify({
    passed: false,
    error: String(error.message || error),
    stack: error.stack || null,
  }, null, 2) + '\n', 'utf8');
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
