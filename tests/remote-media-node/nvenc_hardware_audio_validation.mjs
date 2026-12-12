import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const apiRoot = process.env.SMARTCOURSE_API_ROOT || 'http://127.0.0.1:18312/api/v1';
const origin = process.env.SMARTCOURSE_PUBLIC_ORIGIN || 'http://127.0.0.1:18312';
const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN || '';
const inputPath = process.env.SMARTCOURSE_NVENC_INPUT || 'tests/.local/remote-media-node/input.mp4';
const resultPath = process.env.SMARTCOURSE_NVENC_RESULT || 'tests/.local/remote-media-node/worker-http.json';
const ffprobeBin = process.env.SMARTCOURSE_FFPROBE || 'ffprobe';
const ffmpegBin = process.env.SMARTCOURSE_FFMPEG || 'ffmpeg';
const result = {
  apiRoot,
  origin,
  inputPath,
  configuration: {
    image: process.env.SMARTCOURSE_IMAGE || 'unspecified',
    mode: 'HTTP remote encoder',
    cpuset: '0-3',
    memoryLimitsMiB: { postgres: 1024, storageInit: 128, encoderStorageInit: 128, api: 1024, mediaWorker: 2048, encoder: 3072, total: 7424 },
    gpuDevices: [0, 1, 2, 3],
    expectedVisibleGpuCount: 4,
    tokioWorkerThreads: 4,
    workerConcurrency: 16,
    videoConcurrency: 8,
    documentConcurrency: 4,
    mediaMetadataConcurrency: 8,
    encoderConcurrency: 8,
    encoderQueueCapacity: 8,
    encoderMaximumUploadMiB: 1,
    encoderIdleTimeoutSeconds: 3,
    encoderJobTtlSeconds: 60,
  },
  assertions: [],
  encoders: {},
};

function check(name, condition, details = null) {
  const passed = Boolean(condition);
  result.assertions.push({ name, passed, details });
  if (!passed) throw new Error(name + (details === null ? '' : ' ' + JSON.stringify(details)));
}

async function request(pathname, { method = 'GET', cookie = '', body, form } = {}) {
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  let requestBody;
  if (form) {
    requestBody = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }
  const response = await fetch(apiRoot + pathname, { method, headers, body: requestBody });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json = null;
  try { json = JSON.parse(bytes.toString('utf8')); } catch {}
  return { status: response.status, json, bytes, headers: response.headers };
}

async function waitFor(label, action, predicate, timeoutMs = 120000, observe = null) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await action();
    if (observe) observe(last);
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label + ' timed out: ' + JSON.stringify(last));
}

function runLocal(program, args) {
  const child = spawnSync(program, args, { encoding: 'utf8', windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`${program} failed (${child.status}): ${(child.stderr || '').trim()}`);
  }
  return child.stdout;
}

function saveResult() {
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  const extension = path.extname(resultPath) || '.json';
  const stem = path.basename(resultPath, extension);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const target = attempt === 0
      ? resultPath
      : path.join(path.dirname(resultPath), `${stem}-${randomUUID()}${extension}`);
    result.savedTo = target;
    try {
      fs.writeFileSync(target, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      return target;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Could not choose a new result path without overwriting an existing file.');
}

async function encode(cookie, sourceId, encoder, expectedCodec, expectedAudioCodec, expectedContentType, extension, options, label = 'single', observe = null) {
  const jobLabel = `${label} ${encoder}`;
  const queued = await request('/assets/' + sourceId + '/encode', {
    method: 'POST',
    cookie,
    body: { encoder, ...options },
  });
  check(jobLabel + ' job is accepted', queued.status === 200 && queued.json?.job_id && queued.json?.asset_id, queued.json);

  const job = await waitFor(
    jobLabel + ' job',
    () => request('/jobs/' + queued.json.job_id, { cookie }),
    response => response.status === 200 && ['completed', 'failed', 'cancelled'].includes(response.json?.status),
    180000,
    observe,
  );
  check(jobLabel + ' job completes', job.json?.status === 'completed', job.json);
  check(jobLabel + ' job preserves requested encoding options',
    job.json?.result?.encoding?.encoder === encoder &&
      Object.entries(options).every(([key, value]) => job.json?.result?.encoding?.[key] === value),
    job.json?.result);

  const metadata = await request('/assets/' + queued.json.asset_id + '/metadata', { cookie });
  check(jobLabel + ' output metadata is ready',
    metadata.status === 200 && metadata.json?.state === 'ready' &&
      metadata.json?.metadata?.codec === expectedCodec &&
      metadata.json?.metadata?.width === 320 &&
      metadata.json?.metadata?.height === 180 &&
      metadata.json?.metadata?.frame_rate === '24/1',
    metadata.json);

  const downloaded = await request('/assets/' + queued.json.asset_id, { cookie });
  check(jobLabel + ' output downloads as non-empty media',
    downloaded.status === 200 && downloaded.bytes.length > 0 &&
      String(downloaded.headers.get('content-type') || '').startsWith(expectedContentType),
    { status: downloaded.status, bytes: downloaded.bytes.length, contentType: downloaded.headers.get('content-type') });

  const outputPath = path.join(path.dirname(resultPath), `${label}-${encoder}-${queued.json.job_id}.${extension}`);
  fs.writeFileSync(outputPath, downloaded.bytes, { flag: 'wx' });
  const probe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,duration:format=duration',
    '-of', 'json',
    outputPath,
  ]));
  const video = probe.streams?.find(stream => stream.codec_type === 'video');
  const audio = probe.streams?.find(stream => stream.codec_type === 'audio');
  const duration = Number(probe.format?.duration);
  check(jobLabel + ' output has the expected video codec, size, and frame rate',
    video?.codec_name === expectedCodec && video?.width === 320 && video?.height === 180 &&
      video?.avg_frame_rate === '24/1', video);
  check(jobLabel + ' output keeps the expected audio codec', audio?.codec_name === expectedAudioCodec, audio);
  check(jobLabel + ' output duration remains close to the 2 second source',
    Number.isFinite(duration) && Math.abs(duration - 2) <= 0.25, { duration: probe.format?.duration });
  runLocal(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-xerror', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
  check(jobLabel + ' downloaded output decodes fully', true, { outputPath });

  result.encoders[`${label}-${encoder}`] = {
    jobId: queued.json.job_id,
    assetId: queued.json.asset_id,
    metadata: metadata.json?.metadata,
    bytes: downloaded.bytes.length,
    outputPath,
    probe,
    decoded: true,
  };
  return job.json;
}

async function runParallelBatch(cookie, sourceId) {
  const cases = [
    { encoder: 'h264_nvenc', videoCodec: 'h264', audioCodec: 'aac', contentType: 'video/mp4', extension: 'mp4', options: { cq: 22, preset: 'p6' } },
    { encoder: 'hevc_nvenc', videoCodec: 'hevc', audioCodec: 'aac', contentType: 'video/mp4', extension: 'mp4', options: { cq: 22, preset: 'p6' } },
    { encoder: 'libvpx-vp9', videoCodec: 'vp9', audioCodec: 'opus', contentType: 'video/webm', extension: 'webm', options: { crf: 24, cpu_used: 2 } },
    { encoder: 'libx264', videoCodec: 'h264', audioCodec: 'aac', contentType: 'video/mp4', extension: 'mp4', options: { crf: 23, preset: 'medium' } },
  ];
  const jobs = Array.from({ length: 8 }, (_, index) => cases[index % cases.length]);
  const observed = Array(jobs.length).fill(null);
  let maxObservedRunning = 0;
  const observe = index => response => {
    if (response.status === 200 && typeof response.json?.status === 'string') {
      observed[index] = response.json.status;
      const running = observed.filter(status => status === 'running').length;
      maxObservedRunning = Math.max(maxObservedRunning, running);
    }
  };

  const settled = await Promise.allSettled(jobs.map((item, index) => encode(
    cookie,
    sourceId,
    item.encoder,
    item.videoCodec,
    item.audioCodec,
    item.contentType,
    item.extension,
    item.options,
    `batch-${String(index + 1).padStart(2, '0')}`,
    observe(index),
  )));
  const completed = settled.filter(item => item.status === 'fulfilled').length;
  const failures = settled
    .map((item, index) => item.status === 'rejected' ? { index: index + 1, error: String(item.reason?.message || item.reason) } : null)
    .filter(Boolean);
  result.parallelBatch = {
    expected: jobs.length,
    completed,
    failed: jobs.length - completed,
    maxObservedRunning,
    observedStatuses: observed,
    failures,
  };
  check('all eight parallel encoding jobs complete with valid outputs', completed === 8, result.parallelBatch);
}

async function main() {
  if (!adminToken || adminToken.length < 32) throw new Error('SMARTCOURSE_ADMIN_TOKEN must contain at least 32 characters.');
  if (!fs.existsSync(inputPath)) throw new Error('NVENC input fixture was not found: ' + inputPath);
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });

  const fixtureProbe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    inputPath,
  ]));
  const sourceVideo = fixtureProbe.streams?.find(stream => stream.codec_type === 'video');
  const sourceAudio = fixtureProbe.streams?.find(stream => stream.codec_type === 'audio');
  const sourceDuration = Number(fixtureProbe.format?.duration);
  check('source fixture has 320x180 MPEG-4 video at 24 fps',
    sourceVideo?.codec_name === 'mpeg4' && sourceVideo?.width === 320 && sourceVideo?.height === 180 &&
      sourceVideo?.avg_frame_rate === '24/1', sourceVideo);
  check('source fixture has AAC audio and a two second duration',
    sourceAudio?.codec_name === 'aac' && Number.isFinite(sourceDuration) && Math.abs(sourceDuration - 2) <= 0.25,
    { audio: sourceAudio, duration: fixtureProbe.format?.duration });
  result.source = { bytes: fs.statSync(inputPath).size, probe: fixtureProbe };

  const login = await request('/auth/admin', { method: 'POST', body: { token: adminToken } });
  const setCookie = login.headers.get('set-cookie') || '';
  const match = /smartcourse_session=([^;]+)/.exec(setCookie);
  check('administrator login succeeds on the GPU validation API', login.status === 200 && Boolean(match), { status: login.status });
  const cookie = 'smartcourse_session=' + match[1];

  const workers = await waitFor(
    'GPU media worker capability registration',
    () => request('/media/encoders', { cookie }),
    response => response.status === 200 && response.json?.workers?.some(worker => {
      const encoders = worker.capabilities?.encoders || [];
      return encoders.includes('h264_nvenc') && encoders.includes('hevc_nvenc') && worker.capabilities?.probe === true;
    }),
    60000,
  );
  const gpuWorker = workers.json.workers.find(worker => {
    const encoders = worker.capabilities?.encoders || [];
    return encoders.includes('h264_nvenc') && encoders.includes('hevc_nvenc');
  });
  check('GPU worker advertises H.264 and HEVC NVENC', Boolean(gpuWorker), workers.json);

  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(inputPath)], { type: 'video/mp4' }), 'nvenc-input.mp4');
  const uploaded = await request('/assets', { method: 'POST', cookie, form });
  check('GPU validation API accepts the source MP4', uploaded.status === 200 && uploaded.json?.id, uploaded.json);
  const sourceId = uploaded.json.id;

  const source = await waitFor(
    'source probe',
    () => request('/assets/' + sourceId + '/metadata', { cookie }),
    response => response.status === 200 && response.json?.state === 'ready' &&
      response.json?.metadata?.width === 320 && response.json?.metadata?.height === 180 &&
      response.json?.metadata?.frame_rate === '24/1',
    60000,
  );
  check('GPU worker probes the source before encoding', source.json?.metadata?.duration > 0, source.json);

  await encode(cookie, sourceId, 'h264_nvenc', 'h264', 'aac', 'video/mp4', 'mp4', { cq: 22, preset: 'p6' });
  await encode(cookie, sourceId, 'hevc_nvenc', 'hevc', 'aac', 'video/mp4', 'mp4', { cq: 22, preset: 'p6' });
  await encode(cookie, sourceId, 'libvpx-vp9', 'vp9', 'opus', 'video/webm', 'webm', { crf: 24, cpu_used: 2 });
  await encode(cookie, sourceId, 'libx264', 'h264', 'aac', 'video/mp4', 'mp4', { crf: 23, preset: 'medium' });
  await runParallelBatch(cookie, sourceId);

  result.passed = result.assertions.every(assertion => assertion.passed);
  const savedTo = saveResult();
  console.log(JSON.stringify({ passed: result.passed, assertions: result.assertions.length, resultPath: savedTo }, null, 2));
}

main().catch(error => {
  result.passed = false;
  result.error = String(error?.message || error);
  result.stack = error?.stack || null;
  try { saveResult(); } catch (saveError) { result.saveError = String(saveError?.message || saveError); }
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
