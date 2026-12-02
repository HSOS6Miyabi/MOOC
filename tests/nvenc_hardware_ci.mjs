import fs from 'node:fs';
import path from 'node:path';

const apiRoot = process.env.SMARTCOURSE_API_ROOT || 'http://127.0.0.1:18312/api/v1';
const origin = process.env.SMARTCOURSE_PUBLIC_ORIGIN || 'http://127.0.0.1:18312';
const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN || '';
const inputPath = process.env.SMARTCOURSE_NVENC_INPUT || '.local/nvenc-hardware/input.mp4';
const resultPath = process.env.SMARTCOURSE_NVENC_RESULT || '.local/nvenc-hardware/result.json';
const result = { apiRoot, origin, inputPath, assertions: [], encoders: {} };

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

async function waitFor(label, action, predicate, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await action();
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label + ' timed out: ' + JSON.stringify(last));
}

async function encode(cookie, sourceId, encoder, expectedCodec) {
  const queued = await request('/assets/' + sourceId + '/encode', {
    method: 'POST',
    cookie,
    body: { encoder, cq: 22, preset: 'p6' },
  });
  check(encoder + ' job is accepted', queued.status === 200 && queued.json?.job_id && queued.json?.asset_id, queued.json);

  const job = await waitFor(
    encoder + ' job',
    () => request('/jobs/' + queued.json.job_id, { cookie }),
    response => response.status === 200 && ['completed', 'failed', 'cancelled'].includes(response.json?.status),
    180000,
  );
  check(encoder + ' job completes', job.json?.status === 'completed', job.json);
  check(encoder + ' job preserves CQ and preset',
    job.json?.result?.encoding?.cq === 22 && job.json?.result?.encoding?.preset === 'p6' &&
      job.json?.result?.encoding?.encoder === encoder,
    job.json?.result);

  const metadata = await request('/assets/' + queued.json.asset_id + '/metadata', { cookie });
  check(encoder + ' output metadata is ready',
    metadata.status === 200 && metadata.json?.state === 'ready' &&
      metadata.json?.metadata?.codec === expectedCodec &&
      metadata.json?.metadata?.width === 320 &&
      metadata.json?.metadata?.height === 180 &&
      metadata.json?.metadata?.frame_rate === '24/1',
    metadata.json);

  const downloaded = await request('/assets/' + queued.json.asset_id, { cookie });
  check(encoder + ' output downloads as non-empty MP4',
    downloaded.status === 200 && downloaded.bytes.length > 0 &&
      String(downloaded.headers.get('content-type') || '').startsWith('video/mp4'),
    { status: downloaded.status, bytes: downloaded.bytes.length, contentType: downloaded.headers.get('content-type') });

  result.encoders[encoder] = {
    jobId: queued.json.job_id,
    assetId: queued.json.asset_id,
    metadata: metadata.json?.metadata,
    bytes: downloaded.bytes.length,
  };
}

async function main() {
  if (!adminToken || adminToken.length < 32) throw new Error('SMARTCOURSE_ADMIN_TOKEN must contain at least 32 characters.');
  if (!fs.existsSync(inputPath)) throw new Error('NVENC input fixture was not found: ' + inputPath);
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });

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

  await encode(cookie, sourceId, 'h264_nvenc', 'h264');
  await encode(cookie, sourceId, 'hevc_nvenc', 'hevc');

  result.passed = result.assertions.every(assertion => assertion.passed);
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ passed: result.passed, assertions: result.assertions.length, resultPath }, null, 2));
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
