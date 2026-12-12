'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function loadPlaywright() {
  const configured = process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE;
  if (configured) return require(configured);
  try {
    return require('playwright');
  } catch {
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
}

function assert(condition, message, details) {
  if (!condition) {
    const suffix = details === undefined ? '' : ' ' + JSON.stringify(details);
    throw new Error(message + suffix);
  }
}

function createInput(file) {
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', "color=c=white:size=96x54:rate=12,drawtext=text='SmartCourse':fontcolor=black:fontsize=13:x=12:y=20",
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '1', '-shortest',
    '-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    file,
  ], { stdio: 'inherit' });
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,duration:stream_tags=DURATION:format=duration',
    '-of', 'json', file,
  ], { encoding: 'utf8' }));
}
function durationSeconds(stream, format) {
  const direct = Number(stream?.duration);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const tag = stream?.tags?.DURATION;
  if (typeof tag === 'string') {
    const parts = tag.split(':').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  const fallback = Number(format?.duration);
  return Number.isFinite(fallback) ? fallback : NaN;
}

function rate(value) {
  const parts = String(value || '').split('/').map(Number);
  return parts.length === 2 && parts[1] ? parts[0] / parts[1] : Number(value);
}

function textRegionVariance(file) {
  const pixels = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-ss', '0.4', '-i', file,
    '-frames:v', '1',
    '-vf', 'crop=76:24:10:15,format=gray',
    '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
  ]);
  if (!pixels.length) return 0;
  let sum = 0;
  for (const value of pixels) sum += value;
  const mean = sum / pixels.length;
  let squared = 0;
  for (const value of pixels) squared += (value - mean) ** 2;
  return squared / pixels.length;
}

async function main() {
  const origin = process.env.SMARTCOURSE_UI_ORIGIN || 'http://localhost:5174';
  const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN || 'smartcourse-development-admin-token-2026';
  const resultPath = process.env.SMARTCOURSE_BROWSER_MEDIA_RESULT ||
    path.resolve(__dirname, '..', '..', '.local', 'browser-media-e2e.json');
  const inputPath = path.join(os.tmpdir(), 'smartcourse-browser-media-' + process.pid + '.mp4');
  const outputPath = path.join(os.tmpdir(), 'smartcourse-browser-media-' + process.pid + '.webm');
  const hevcPath = path.join(os.tmpdir(), 'smartcourse-browser-hevc-' + process.pid + '.mp4');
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
    const runtimeRequests = [];
    const workspaceRequests = [];
    context.on('request', request => {
      if (request.url().includes('/media-runtime/')) runtimeRequests.push(request.url());
      if (new URL(request.url()).pathname === '/encoding.html') workspaceRequests.push(request.url());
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

    const videoUploadPolicies = await page.evaluate(async () => {
      const { needsTeacherVersionChoice, encodingParameterSummary, synchronizedTrialTime, availableEncoderOptions } = await import('/src/components/VideoUpload.tsx');
      return {
        noServer: availableEncoderOptions('server',[]),
        onlyNvenc: availableEncoderOptions('server',[{capabilities:{encoders:['h264_nvenc','unknown','h264_nvenc']}}]),
        browserOnly: availableEncoderOptions('browser',[]),
        smaller: needsTeacherVersionChoice(1000, 900),
        equal: needsTeacherVersionChoice(1000, 1000),
        larger: needsTeacherVersionChoice(1000, 1200),
        browserVp9: encodingParameterSummary('browser','libvpx-vp9',31,4,20,'medium','p6'),
        serverNvenc: encodingParameterSummary('server','h264_nvenc',24,2,18,'medium','p7'),
        syncSame: synchronizedTrialTime(4, 10),
        syncOutside: synchronizedTrialTime(12, 10),
        syncUnavailable: synchronizedTrialTime(4, Number.NaN),
      };
    });
    check('encoding options reflect reported worker capabilities', videoUploadPolicies.noServer.length === 0 && JSON.stringify(videoUploadPolicies.onlyNvenc) === '["h264_nvenc"]' && JSON.stringify(videoUploadPolicies.browserOnly) === '["libvpx-vp9"]', videoUploadPolicies);
    check('video upload asks the teacher to choose when encoding is not smaller',
      videoUploadPolicies.smaller === false && videoUploadPolicies.equal === true && videoUploadPolicies.larger === true,
      videoUploadPolicies);
    check('trial encoding records the actual encoder and quality parameters',
      videoUploadPolicies.browserVp9 === '浏览器 · WebM / VP9 · CRF 31 · cpu-used=4' &&
      videoUploadPolicies.serverNvenc === '服务器 · H.264 / NVENC · CQ 18 · preset=p7',
      videoUploadPolicies);
    check('trial preview synchronization uses only the shared video duration',
      videoUploadPolicies.syncSame === 4 &&
      videoUploadPolicies.syncOutside === null &&
      videoUploadPolicies.syncUnavailable === null,
      videoUploadPolicies);

    const runtimeBeforeEncoding = runtimeRequests.length;
    const workspaceBeforeEncoding = workspaceRequests.length;
    const encoded = await page.evaluate(async payload => {
      const { vp9Arguments } = await import('/src/lib/browserEncoding.ts');
      const { encodeVideoInWorkspace } = await import('/src/lib/browserEncodingClient.ts');
      const args = vp9Arguments(31, 4, 16);
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      const file = new File([bytes], 'browser-input.mp4', { type: 'video/mp4', lastModified: 1700000000000 });
      const progress = [];
      const logs = [];
      const controller = new AbortController();
      let output;
      try {
        output = await encodeVideoInWorkspace(file, 31, 4, value => progress.push(value), controller.signal, message => logs.push(message));
      } catch (error) {
        return { args, progress, logs: logs.slice(-80), error: String(error && error.message || error) };
      }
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
        args,
        progress,
        logs: logs.slice(-80),
        error: null,
        outputName: output.name,
        outputType: output.type,
        outputSize: output.size,
        outputBase64: btoa(binary),
        playback,
      };
    }, inputBase64);

    result.encoding = {
      args: encoded.args,
      error: encoded.error || null,
      logs: encoded.logs || [],
      runtimeRequests: [...new Set(runtimeRequests)],
      progress: encoded.progress,
      outputName: encoded.outputName,
      outputType: encoded.outputType,
      outputSize: encoded.outputSize,
      playback: encoded.playback,
    };
    check('browser VP9 encoding completes without a WebAssembly runtime failure', !encoded.error, { error: encoded.error, logs: encoded.logs });
    check('VP9 command applies CRF, effort, row multithreading and bounded browser threads',
      encoded.args.includes('-crf') && encoded.args[encoded.args.indexOf('-crf') + 1] === '31' &&
      encoded.args.includes('-cpu-used') && encoded.args[encoded.args.indexOf('-cpu-used') + 1] === '4' &&
      encoded.args.includes('-row-mt') && encoded.args[encoded.args.indexOf('-row-mt') + 1] === '1' &&
      encoded.args.includes('-threads') && encoded.args[encoded.args.lastIndexOf('-threads') + 1] === '2' &&
      encoded.args.includes('libvorbis'),
      encoded.args);
    check('FFmpeg browser runtime is loaded only when encoding starts',
      runtimeBeforeEncoding === 0 &&
      result.encoding.runtimeRequests.some(name => name.includes('/media-runtime/ffmpeg-core.js')) &&
      result.encoding.runtimeRequests.some(name => name.includes('/media-runtime/ffmpeg-core.wasm')),
      { before: runtimeBeforeEncoding, requests: result.encoding.runtimeRequests });
    check('encoding uses a dedicated document only after the teacher starts encoding, then releases it',
      workspaceBeforeEncoding === 0 && workspaceRequests.length === 1 &&
      await page.locator('iframe[data-smartcourse-encoding]').count() === 0,
      { before: workspaceBeforeEncoding, workspaceRequests });

    fs.writeFileSync(outputPath, Buffer.from(encoded.outputBase64, 'base64'));
    const metadata = probe(outputPath);
    const videoStream = metadata.streams?.find(stream => stream.codec_type === 'video');
    const audioStream = metadata.streams?.find(stream => stream.codec_type === 'audio');
    result.encoding.ffprobe = { video: videoStream, audio: audioStream, format: metadata.format };
    const textVariance = textRegionVariance(outputPath);
    result.encoding.textRegionVariance = textVariance;
    check('browser output is VP9 with the source dimensions and frame rate',
      videoStream && videoStream.codec_name === 'vp9' && videoStream.width === 96 && videoStream.height === 54 &&
      Math.abs(rate(videoStream.r_frame_rate) - 12) < 0.01,
      videoStream);
    check('browser output preserves visible high-contrast course text',
      textVariance >= 250,
      { textVariance });
    check('browser output preserves audio as 48 kHz Vorbis',
      audioStream && audioStream.codec_name === 'vorbis' && audioStream.sample_rate === '48000',
      audioStream);
    const videoDuration = durationSeconds(videoStream, metadata.format);
    const audioDuration = durationSeconds(audioStream, metadata.format);
    check('browser output keeps audio and video duration synchronized',
      Number.isFinite(videoDuration) && Number.isFinite(audioDuration) &&
      Math.abs(videoDuration - audioDuration) <= 0.15,
      { videoDuration, audioDuration, format: metadata.format });
    check('Chromium can decode and play the encoded WebM output',
      encoded.playback.readyState >= 3 && encoded.playback.duration > 0 &&
      encoded.playback.width === 96 && encoded.playback.height === 54 && encoded.playback.playSucceeded,
      encoded.playback);

    execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-y','-i',inputPath,'-c:v','libx265','-preset','ultrafast','-pix_fmt','yuv420p','-tag:v','hvc1','-c:a','aac','-movflags','+faststart',hevcPath], {stdio:'pipe'});
    const hevcPlayback = await page.evaluate(async payload => {
      const {attachAdaptivePlayback}=await import('/src/lib/adaptiveVideoPlayback.ts');
      const video=document.createElement('video');
      video.muted=true;video.playsInline=true;video.dataset.adaptiveVideo='true';document.body.append(video);
      const source=URL.createObjectURL(new Blob([Uint8Array.from(atob(payload),char=>char.charCodeAt(0))],{type:'video/mp4'}));
      const logs=[],originalInfo=console.info;
      console.info=(...args)=>{if(args[0]==='[video playback]')logs.push(args[1]);originalInfo.apply(console,args);};
      let dispose,timeout;
      try {
        const ready=new Promise((resolve,reject)=>{
          timeout=setTimeout(()=>reject(new Error('HEVC software playback timed out')),180000);
          video.addEventListener('loadeddata',()=>{if(video.src!==source&&logs.some(log=>log.decoder==='wasm-ffmpeg-software'&&log.state==='ready'))resolve();});
          dispose=attachAdaptivePlayback(video,source,{onFailure:()=>reject(new Error('HEVC software playback failed'))});
          Object.defineProperty(video,'error',{configurable:true,get:()=>({code:4})});
          video.dispatchEvent(new Event('error'));
          delete video.error;
        });
        await ready;
        await video.play();
        await new Promise(resolve=>setTimeout(resolve,250));
        return {width:video.videoWidth,height:video.videoHeight,time:video.currentTime,logs};
      } finally {
        clearTimeout(timeout);dispose?.();video.remove();URL.revokeObjectURL(source);console.info=originalInfo;
      }
    }, fs.readFileSync(hevcPath).toString('base64'));
    check('unsupported HEVC is software decoded in the browser and played locally',hevcPlayback.width===96&&hevcPlayback.height===54&&hevcPlayback.time>0&&hevcPlayback.logs.some(log=>log.codec==='hevc'&&log.decoder==='wasm-ffmpeg-software'&&log.state==='ready'&&log.playbackCodec==='vp9')&&await page.locator('iframe[data-smartcourse-encoding]').count()===0,hevcPlayback);

    const cancelledEncoding = await page.evaluate(async payload => {
      const { encodeVideoInWorkspace } = await import('/src/lib/browserEncodingClient.ts');
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      const file = new File([bytes], 'cancel-input.mp4', { type: 'video/mp4' });
      const controller = new AbortController();
      const work = encodeVideoInWorkspace(file, 31, 4, () => {}, controller.signal)
        .then(() => ({ cancelled: false, message: '' }))
        .catch(error => ({ cancelled: true, message: String(error && error.message || error) }));
      setTimeout(() => controller.abort(), 0);
      return work;
    }, inputBase64);
    check('browser VP9 encoding can be cancelled', cancelledEncoding.cancelled && cancelledEncoding.message.includes('取消') &&
      await page.locator('iframe[data-smartcourse-encoding]').count() === 0, cancelledEncoding);

    const uploadChecks = await page.evaluate(async () => {
      const { upload } = await import('/src/lib/api.ts');
      const multipartFile = new File([new Uint8Array(19 * 1024 * 1024)], 'multipart-cancel.txt', {
        type: 'text/plain',
        lastModified: 1700000000001,
      });
      const multipartController = new AbortController();
      const originalFetch = globalThis.fetch.bind(globalThis);
      const originalXhrOpen = XMLHttpRequest.prototype.open;
      let multipartRequestSeen = false;
      XMLHttpRequest.prototype.open = function(method, url, ...args) {
        if (String(url).includes('/api/v1/assets')) {
          multipartRequestSeen = true;
          setTimeout(() => multipartController.abort(), 0);
        }
        return originalXhrOpen.call(this, method, url, ...args);
      };
      let multipartCancelled = false;
      let multipartMessage = '';
      try {
        await upload(multipartFile, false, () => {}, multipartController.signal);
      } catch (error) {
        multipartCancelled = multipartController.signal.aborted;
        multipartMessage = String(error && error.message || error);
      } finally {
        XMLHttpRequest.prototype.open = originalXhrOpen;
      }

      const chunkedFile = new File([new Uint8Array(20 * 1024 * 1024 + 1024)], 'resume-upload.mp4', {
        type: 'video/mp4',
        lastModified: 1700000000002,
      });
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await chunkedFile.arrayBuffer())), value => value.toString(16).padStart(2, '0')).join('');
      const key = 'smartcourse-upload-v2:' + JSON.stringify([chunkedFile.name, chunkedFile.size, digest, null]);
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
        await upload(chunkedFile, false, () => {}, firstController.signal, undefined, undefined, undefined, false);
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
        completed = await upload(chunkedFile, false, () => {}, new AbortController().signal, undefined, undefined, undefined, false);
      } finally {
        globalThis.fetch = originalFetch;
      }
      const largeTextFile = new File([new Uint8Array(20 * 1024 * 1024 + 2048)], 'large-resource.txt', {
        type: 'text/plain',
        lastModified: 1700000000003,
      });
      const textCompleted = await upload(
        largeTextFile,
        false,
        () => {},
        new AbortController().signal,
      );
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
        textCompleted,
        keyRemoved: localStorage.getItem(key) === null,
      };
    });
    result.upload = uploadChecks;
    check('multipart upload can be cancelled while the request is in progress',
      uploadChecks.multipartRequestSeen && uploadChecks.multipartCancelled,
      uploadChecks);
    check('chunked upload keeps completed chunks after cancellation',
      uploadChecks.firstCancelled && Boolean(uploadChecks.savedUploadId) &&
      uploadChecks.firstChunkPositions.includes(0) && uploadChecks.firstChunkPositions.includes(1),
      uploadChecks);
    check('chunked upload resumes without retransmitting the completed first chunk',
      !uploadChecks.secondChunkPositions.includes(0) &&
      uploadChecks.secondChunkPositions.includes(1) && uploadChecks.secondChunkPositions.includes(2) &&
      uploadChecks.completed && uploadChecks.completed.id && uploadChecks.keyRemoved,
      uploadChecks);
    check('large text resources use resumable upload and become immediately ready',
      uploadChecks.textCompleted?.media_type === 'text/plain' &&
      uploadChecks.textCompleted?.state === 'ready' &&
      Boolean(uploadChecks.textCompleted?.id),
      uploadChecks.textCompleted);

    result.browser.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
    check('browser test page is cross-origin isolated', result.browser.crossOriginIsolated === true, result.browser);
    result.passed = result.assertions.every(item => item.passed);
    await context.close();
  } finally {
    await browser.close();
    for (const file of [inputPath, outputPath, hevcPath]) {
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
  fs.writeFileSync(resultPath, JSON.stringify({ passed: false, error: String(error.message || error), stack: error.stack || null }, null, 2) + '\n', 'utf8');
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
