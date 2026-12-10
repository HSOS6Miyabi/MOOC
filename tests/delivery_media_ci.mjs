import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const apiRoot = process.env.SMARTCOURSE_API_ROOT || 'http://127.0.0.1:18300/api/v1';
const origin = process.env.SMARTCOURSE_PUBLIC_ORIGIN || 'http://localhost:5173';
const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN || 'smartcourse-development-admin-token-2026';
const resultPath = process.env.SMARTCOURSE_DELIVERY_MEDIA_RESULT || '.local/delivery-media.json';
const expectNvenc = process.env.SMARTCOURSE_EXPECT_NVENC || '';
const result = { apiRoot, origin, expectNvenc, assertions: [] };

function check(name, condition, details = null) {
  result.assertions.push({ name, passed: Boolean(condition), details });
  if (!condition) throw new Error(name + (details === null ? '' : ' ' + JSON.stringify(details)));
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

async function waitFor(label, action, predicate, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await action();
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label + ' timed out: ' + JSON.stringify(last));
}

function probe(file) {
  return JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate',
    '-of', 'json', file,
  ], { encoding: 'utf8' }));
}

function frameRate(value) {
  const [a, b] = String(value || '').split('/').map(Number);
  return b ? a / b : a;
}

async function main() {
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  const input = path.join(os.tmpdir(), 'smartcourse-delivery-' + process.pid + '.mp4');
  const output = path.join(os.tmpdir(), 'smartcourse-delivery-' + process.pid + '.webm');
  try {
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=15',
      '-t', '1.2', '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
      input,
    ], { stdio: 'inherit' });

    const login = await request('/auth/admin', { method: 'POST', body: { token: adminToken } });
    const setCookie = login.headers.get('set-cookie') || '';
    const match = /smartcourse_session=([^;]+)/.exec(setCookie);
    check('delivery API administrator login succeeds', login.status === 200 && Boolean(match), { status: login.status });
    const cookie = 'smartcourse_session=' + match[1];

    const workers = await waitFor(
      'media worker capability registration',
      () => request('/media/encoders', { cookie }),
      response => response.status === 200 && response.json?.workers?.some(worker =>
        Array.isArray(worker.capabilities?.encoders) && worker.capabilities.encoders.includes('libvpx-vp9') &&
        worker.capabilities?.probe === true
      ),
      45000,
    );
    check('media worker advertises VP9 and ffprobe capabilities', workers.status === 200, workers.json);
    const mediaWorker = workers.json?.workers?.find(worker =>
      Array.isArray(worker.capabilities?.encoders) && worker.capabilities.encoders.includes('libvpx-vp9') &&
      worker.capabilities?.probe === true
    );
    if (expectNvenc === 'absent') {
      check('media worker does not advertise NVENC without an NVIDIA GPU',
        !mediaWorker.capabilities.encoders.includes('h264_nvenc') &&
        !mediaWorker.capabilities.encoders.includes('hevc_nvenc'),
        mediaWorker.capabilities);
    } else if (expectNvenc === 'present') {
      check('media worker advertises NVENC on the configured NVIDIA host',
        mediaWorker.capabilities.encoders.includes('h264_nvenc') ||
        mediaWorker.capabilities.encoders.includes('hevc_nvenc'),
        mediaWorker.capabilities);
    }

    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(input)], { type: 'video/mp4' }), 'delivery-input.mp4');
    const uploaded = await request('/assets', { method: 'POST', cookie, form });
    check('delivery API accepts a real MP4 upload', uploaded.status === 200 && Boolean(uploaded.json?.id), { status: uploaded.status, body: uploaded.json });
    const sourceId = uploaded.json.id;

    const readySource = await waitFor(
      'source video probe',
      () => request('/assets/' + sourceId + '/metadata', { cookie }),
      response => response.status === 200 && response.json?.state === 'ready' && response.json?.metadata?.duration > 0,
      45000,
    );
    check('media worker probes the uploaded video', readySource.json.metadata?.width === 160 && readySource.json.metadata?.height === 90, readySource.json);

    const encoded = await request('/assets/' + sourceId + '/encode', {
      method: 'POST',
      cookie,
      body: { encoder: 'libvpx-vp9', crf: 31, cpu_used: 4 },
    });
    check('delivery API queues a VP9 media job', encoded.status === 200 && Boolean(encoded.json?.job_id) && Boolean(encoded.json?.asset_id), encoded.json);

    const job = await waitFor(
      'VP9 media job',
      () => request('/jobs/' + encoded.json.job_id, { cookie }),
      response => response.status === 200 && ['completed', 'failed', 'cancelled'].includes(response.json?.status),
      120000,
    );
    check('media worker completes the VP9 job', job.json?.status === 'completed', job.json);
    check('VP9 job preserves the requested CRF and effort',
      job.json?.result?.encoding?.crf === 31 && job.json?.result?.encoding?.cpu_used === 4,
      job.json?.result);

    const readyOutput = await request('/assets/' + encoded.json.asset_id + '/metadata', { cookie });
    check('encoded asset is ready', readyOutput.status === 200 && readyOutput.json?.state === 'ready', readyOutput.json);
    const download = await request('/assets/' + encoded.json.asset_id, { cookie });
    check('encoded asset can be downloaded', download.status === 200 && download.bytes.length > 0, { status: download.status, size: download.bytes.length });
    fs.writeFileSync(output, download.bytes);

    const metadata = probe(output).streams?.[0];
    result.output = metadata;
    check('delivery media output is VP9 at the original dimensions and frame rate',
      metadata?.codec_name === 'vp9' && metadata?.width === 160 && metadata?.height === 90 &&
      Math.abs(frameRate(metadata?.r_frame_rate) - 15) < 0.01,
      metadata);

    check('media worker advertises HEVC CPU encoding',mediaWorker.capabilities.encoders.includes('libx265'),mediaWorker.capabilities);
    const defaultJob=await request('/assets/'+sourceId+'/encode',{method:'POST',cookie,body:{}});
    check('delivery API accepts default encoding options',defaultJob.status===200&&Boolean(defaultJob.json?.job_id),defaultJob.json);
    const defaultResult=await waitFor('default HEVC media job',()=>request('/jobs/'+defaultJob.json.job_id,{cookie}),response=>response.status===200&&['completed','failed','cancelled'].includes(response.json?.status),120000);
    check('default server encoding completes with HEVC',defaultResult.json?.status==='completed'&&['hevc_nvenc','libx265'].includes(defaultResult.json?.result?.encoding?.encoder),defaultResult.json);
    const hevcAsset=await request('/assets/'+defaultJob.json.asset_id+'/metadata',{cookie});
    check('default encoded asset is HEVC MP4 at the source dimensions',hevcAsset.status===200&&hevcAsset.json?.state==='ready'&&hevcAsset.json?.media_type==='video/mp4'&&hevcAsset.json?.metadata?.codec==='hevc'&&hevcAsset.json?.metadata?.width===160&&hevcAsset.json?.metadata?.height===90,hevcAsset.json);
    result.passed = result.assertions.every(item => item.passed);
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ passed: result.passed, resultPath, assertions: result.assertions.length }, null, 2));
  } finally {
    for (const file of [input, output]) {
      try { fs.unlinkSync(file); } catch {}
    }
  }
}

main().catch(error => {
  result.passed = false;
  result.error = String(error?.message || error);
  result.stack = error?.stack || null;
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n');
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
