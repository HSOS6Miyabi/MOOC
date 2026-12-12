import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const baseUrl = process.env.REMOTE_ENCODER_URL || 'http://127.0.0.1:18330';
const token = process.env.REMOTE_ENCODER_TOKEN || '';
const inputPath = process.env.SMARTCOURSE_HTTP_ENCODER_INPUT || 'tests/.local/remote-media-node/input.mp4';
const resultPath = process.env.SMARTCOURSE_HTTP_ENCODER_RESULT || 'tests/.local/remote-media-node/http-encoder-service.json';
const maximumUploadMiB = Number(process.env.SMARTCOURSE_HTTP_ENCODER_MAX_UPLOAD_MIB || '1');
const queueCapacity = Number(process.env.SMARTCOURSE_HTTP_ENCODER_QUEUE_CAPACITY || '2');
const idleTimeoutSeconds = Number(process.env.SMARTCOURSE_HTTP_ENCODER_IDLE_TIMEOUT_SECONDS || '3');
const jobTtlSeconds = Number(process.env.SMARTCOURSE_HTTP_ENCODER_JOB_TTL_SECONDS || '60');
const ffprobeBin = process.env.SMARTCOURSE_FFPROBE || 'ffprobe';
const ffmpegBin = process.env.SMARTCOURSE_FFMPEG || 'ffmpeg';
const parsedBase = new URL(baseUrl);
if (parsedBase.username || parsedBase.password || parsedBase.search || parsedBase.hash) {
  throw new Error('REMOTE_ENCODER_URL must not contain user information, query, or fragment.');
}
const endpointOrigin = parsedBase.origin;
const endpointPath = parsedBase.pathname.replace(/\/+$/, '');
const result = {
  endpointOrigin,
  inputPath,
  configuredMaximumUploadMiB: maximumUploadMiB,
  configuredQueueCapacity: queueCapacity,
  configuredIdleTimeoutSeconds: idleTimeoutSeconds,
  configuredJobTtlSeconds: jobTtlSeconds,
  assertions: [],
  jobs: {},
  skipped: [],
};

function check(name, condition, details = null) {
  const passed = Boolean(condition);
  result.assertions.push({ name, passed, details });
  if (!passed) throw new Error(name + (details === null ? '' : ' ' + JSON.stringify(details)));
}

function runLocal(program, args) {
  const child = spawnSync(program, args, { encoding: 'utf8', windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`${program} failed (${child.status}): ${(child.stderr || '').trim()}`);
  }
  return child.stdout;
}

async function request(pathname, { method = 'GET', authenticated = true, body, contentType } = {}) {
  const headers = {};
  if (authenticated && token) headers.Authorization = `Bearer ${token}`;
  if (contentType) headers['Content-Type'] = contentType;
  const response = await fetch(new URL(`${endpointPath}${pathname}`, endpointOrigin), { method, headers, body });
  const chunks = [];
  if (response.body) {
    for await (const chunk of response.body) chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  let json = null;
  try { json = JSON.parse(bytes.toString('utf8')); } catch {}
  return { status: response.status, json, bytes, headers: response.headers };
}

function jobUrl(id, parameters = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined && value !== null) query.set(key, String(value));
  }
  return `/v1/jobs/${id}${query.size === 0 ? '' : `?${query.toString()}`}`;
}

async function upload(id, parameters, bytes, contentType = 'application/octet-stream') {
  return request(jobUrl(id, parameters), { method: 'POST', body: bytes, contentType });
}

async function waitForJob(id, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await request(`/v1/jobs/${id}`);
    if (last.status === 200 && ['completed', 'failed', 'cancelled'].includes(last.json?.status)) return last;
    if (last.status !== 200) throw new Error(`job ${id} status request failed: ${last.status}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`job ${id} timed out: ${JSON.stringify(last?.json)}`);
}

async function encodeCodec(encoder, parameters, expectedVideoCodec, expectedAudioCodec, contentType, extension) {
  const id = randomUUID();
  const submitted = await upload(id, parameters, fs.readFileSync(inputPath));
  check(`${encoder} raw binary input is queued`,
    submitted.status === 202 && submitted.json?.id === id && ['queued', 'uploading'].includes(submitted.json?.status),
    submitted.json);
  const completed = await waitForJob(id);
  check(`${encoder} job completes`, completed.json?.status === 'completed' && completed.json?.size > 0, completed.json);
  check(`${encoder} job retains its requested parameters`,
    Object.entries(parameters).every(([key, value]) => completed.json?.encoding?.[key] === value),
    completed.json?.encoding);

  const download = await request(`/v1/jobs/${id}/result`);
  const outputPath = path.join(path.dirname(resultPath), `http-${encoder}-${id}.${extension}`);
  check(`${encoder} result streams with its expected container`,
    download.status === 200 && download.bytes.length > 0 &&
      String(download.headers.get('content-type') || '').startsWith(contentType) &&
      Number(download.headers.get('content-length')) === download.bytes.length,
    { status: download.status, bytes: download.bytes.length, contentType: download.headers.get('content-type') });
  fs.writeFileSync(outputPath, download.bytes, { flag: 'wx' });
  const probe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    outputPath,
  ]));
  const video = probe.streams?.find(stream => stream.codec_type === 'video');
  const audio = probe.streams?.find(stream => stream.codec_type === 'audio');
  const duration = Number(probe.format?.duration);
  check(`${encoder} result preserves video size and frame rate`,
    video?.codec_name === expectedVideoCodec && video.width === 320 && video.height === 180 && video.avg_frame_rate === '24/1',
    video);
  check(`${encoder} result uses the expected audio codec`, audio?.codec_name === expectedAudioCodec, audio);
  check(`${encoder} result preserves the two second duration`, Number.isFinite(duration) && Math.abs(duration - 2) <= 0.25,
    { duration: probe.format?.duration });
  runLocal(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-xerror', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
  check(`${encoder} result decodes fully`, true, { outputPath });
  result.jobs[encoder] = {
    id,
    status: completed.json.status,
    bytes: download.bytes.length,
    outputPath,
    probe,
    decoded: true,
    expectedRecycleDirectory: `encoder-job-${id}`,
  };
}

async function saveReport() {
  fs.mkdirSync(path.dirname(resultPath), { recursive: true });
  let target = resultPath;
  if (fs.existsSync(target)) target = resultPath.replace(/\.json$/i, `-${Date.now()}.json`);
  result.savedTo = target;
  const contents = JSON.stringify(result, null, 2) + '\n';
  try {
    fs.writeFileSync(target, contents, { flag: 'wx' });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const alternate = resultPath.replace(/\.json$/i, `-${Date.now()}.json`);
    result.savedTo = alternate;
    fs.writeFileSync(alternate, contents, { flag: 'wx' });
  }
}

async function main() {
  if (!token || token.length < 32) throw new Error('REMOTE_ENCODER_TOKEN must contain at least 32 characters.');
  if (!fs.existsSync(inputPath)) throw new Error(`HTTP encoder input fixture was not found: ${inputPath}`);
  if (!Number.isInteger(maximumUploadMiB) || maximumUploadMiB < 1 || maximumUploadMiB > 16) {
    throw new Error('SMARTCOURSE_HTTP_ENCODER_MAX_UPLOAD_MIB must be an integer from 1 to 16 for the isolated 413 check.');
  }
  if (!Number.isInteger(queueCapacity) || queueCapacity < 2 || queueCapacity > 16) {
    throw new Error('SMARTCOURSE_HTTP_ENCODER_QUEUE_CAPACITY must be an integer from 2 to 16 for queue-full checks.');
  }
  if (!Number.isInteger(idleTimeoutSeconds) || idleTimeoutSeconds < 1) {
    throw new Error('SMARTCOURSE_HTTP_ENCODER_IDLE_TIMEOUT_SECONDS must be a positive integer.');
  }
  if (!Number.isInteger(jobTtlSeconds) || jobTtlSeconds <= idleTimeoutSeconds) {
    throw new Error('SMARTCOURSE_HTTP_ENCODER_JOB_TTL_SECONDS must be greater than the idle timeout.');
  }
  const source = fs.readFileSync(inputPath);
  const fixtureProbe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    inputPath,
  ]));
  const sourceVideo = fixtureProbe.streams?.find(stream => stream.codec_type === 'video');
  const sourceAudio = fixtureProbe.streams?.find(stream => stream.codec_type === 'audio');
  const sourceDuration = Number(fixtureProbe.format?.duration);
  result.sourceBytes = source.length;
  check('source fixture contains expected 320x180/24fps video and AAC audio',
    sourceVideo?.width === 320 && sourceVideo?.height === 180 && sourceVideo?.avg_frame_rate === '24/1' &&
      sourceAudio?.codec_name === 'aac' && Number.isFinite(sourceDuration) && Math.abs(sourceDuration - 2) <= 0.25,
    { video: sourceVideo, audio: sourceAudio, duration: fixtureProbe.format?.duration });

  const health = await request('/health', { authenticated: false });
  check('health endpoint responds without authentication', health.status === 200 && health.json?.status === 'ok', health.json);

  const unauthenticated = await request('/v1/capabilities', { authenticated: false });
  check('capability endpoint rejects missing bearer token', unauthenticated.status === 401, { status: unauthenticated.status });

  const capabilities = await request('/v1/capabilities');
  const encoders = capabilities.json?.encoders || [];
  check('authenticated capability endpoint reports supported encoders',
    capabilities.status === 200 && ['libvpx-vp9', 'libx264', 'libx265', 'h264_nvenc', 'hevc_nvenc'].every(encoder => encoders.includes(encoder)),
    { status: capabilities.status, encoders });
  check('HTTP encoder can see all four GPUs', capabilities.status === 200 && capabilities.json?.gpu_count === 4,
    { status: capabilities.status, gpuCount: capabilities.json?.gpu_count });
  result.capabilities = { encoders, gpuCount: capabilities.json?.gpu_count, encoderConcurrency: capabilities.json?.concurrency };

  const badEncoder = await upload(randomUUID(), { encoder: 'unknown_encoder' }, source);
  check('unsupported encoder parameter returns 400', badEncoder.status === 400, { status: badEncoder.status, error: badEncoder.json?.error });

  const badNumericParameter = await upload(randomUUID(), { encoder: 'libx264', crf: 'not-a-number' }, source);
  check('invalid numeric query parameter returns 400', badNumericParameter.status === 400, { status: badNumericParameter.status });

  const unsupportedContentType = await upload(randomUUID(), { encoder: 'libx264' }, source, 'text/plain');
  check('non-binary content type returns 415', unsupportedContentType.status === 415, { status: unsupportedContentType.status });

  const oversized = Buffer.alloc(maximumUploadMiB * 1024 * 1024 + 1);
  const tooLarge = await upload(randomUUID(), { encoder: 'libx264' }, oversized);
  check('oversized binary upload returns 413', tooLarge.status === 413, { status: tooLarge.status, sentBytes: oversized.length });

  const id = randomUUID();
  const submitted = await upload(id, { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
  check('raw binary upload is accepted asynchronously',
    submitted.status === 202 && submitted.json?.id === id && ['queued', 'uploading'].includes(submitted.json?.status),
    submitted.json);

  const prematureResult = await request(`/v1/jobs/${id}/result`);
  if (prematureResult.status === 409) {
    check('result endpoint reports not-ready while job is incomplete', true, { status: prematureResult.status });
  } else {
    result.skipped.push('Result-not-ready 409 timing check: job completed before the immediate request.');
  }

  const completed = await waitForJob(id);
  check('asynchronous job reaches completed status', completed.json?.status === 'completed' && completed.json?.size > 0, completed.json);
  check('job response retains encoder and requested CRF/preset',
    completed.json?.encoding?.encoder === 'libx264' && completed.json?.encoding?.crf === 23 && completed.json?.encoding?.preset === 'medium',
    completed.json?.encoding);

  const download = await request(`/v1/jobs/${id}/result`);
  const outputPath = path.join(path.dirname(resultPath), `http-libx264-${id}.mp4`);
  check('completed job streams a non-empty MP4 result',
    download.status === 200 && download.bytes.length > 0 &&
      String(download.headers.get('content-type') || '').startsWith('video/mp4') &&
      Number(download.headers.get('content-length')) === download.bytes.length,
    { status: download.status, bytes: download.bytes.length, contentType: download.headers.get('content-type') });
  fs.writeFileSync(outputPath, download.bytes, { flag: 'wx' });
  const probe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,duration:format=duration',
    '-of', 'json',
    outputPath,
  ]));
  const video = probe.streams?.find(stream => stream.codec_type === 'video');
  const audio = probe.streams?.find(stream => stream.codec_type === 'audio');
  const duration = Number(probe.format?.duration);
  check('streamed result keeps expected H.264/AAC video and audio',
    video?.codec_name === 'h264' && video.width === 320 && video.height === 180 && video.avg_frame_rate === '24/1' && audio?.codec_name === 'aac',
    { video, audio });
  check('streamed result preserves approximately two seconds', Number.isFinite(duration) && Math.abs(duration - 2) <= 0.25,
    { duration: probe.format?.duration });
  runLocal(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-xerror', '-nostdin', '-i', outputPath, '-f', 'null', '-']);
  check('downloaded HTTP result fully decodes', true, { outputPath });
  result.jobs.primary = { id, status: completed.json.status, bytes: download.bytes.length, outputPath, probe, decoded: true, expectedRecycleDirectory: `encoder-job-${id}` };

  await encodeCodec('libx265', { encoder: 'libx265', crf: 23, preset: 'medium' }, 'hevc', 'aac', 'video/mp4', 'mp4');
  await encodeCodec('h264_nvenc', { encoder: 'h264_nvenc', cq: 22, preset: 'p6' }, 'h264', 'aac', 'video/mp4', 'mp4');
  await encodeCodec('hevc_nvenc', { encoder: 'hevc_nvenc', cq: 22, preset: 'p6' }, 'hevc', 'aac', 'video/mp4', 'mp4');
  await encodeCodec('libvpx-vp9', { encoder: 'libvpx-vp9', crf: 24, cpu_used: 2 }, 'vp9', 'opus', 'video/webm', 'webm');

  const duplicate = await upload(id, { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
  check('duplicate job ID returns 409', duplicate.status === 409, { status: duplicate.status, error: duplicate.json?.error });

  const cancelInputPath = process.env.SMARTCOURSE_HTTP_ENCODER_CANCEL_INPUT || 'tests/.local/remote-media-node/cancel-input-360p.mp4';
  if (!fs.existsSync(cancelInputPath)) throw new Error(`Cancellation fixture was not found: ${cancelInputPath}`);
  const cancelId = randomUUID();
  const cancelBytes = fs.readFileSync(cancelInputPath);
  const cancelProbe = JSON.parse(runLocal(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    cancelInputPath,
  ]));
  const cancelVideo = cancelProbe.streams?.find(stream => stream.codec_type === 'video');
  const cancelAudio = cancelProbe.streams?.find(stream => stream.codec_type === 'audio');
  const cancelDuration = Number(cancelProbe.format?.duration);
  check('cancellation fixture fits the upload limit and is a 10 second 360p video with AAC audio',
    cancelBytes.length <= maximumUploadMiB * 1024 * 1024 && cancelVideo?.width === 640 &&
      cancelVideo?.height === 360 && cancelVideo?.avg_frame_rate === '30/1' &&
      cancelAudio?.codec_name === 'aac' && Number.isFinite(cancelDuration) && Math.abs(cancelDuration - 10) <= 0.5,
    { bytes: cancelBytes.length, video: cancelVideo, audio: cancelAudio, duration: cancelProbe.format?.duration });
  const cancelUpload = await upload(cancelId, { encoder: 'libvpx-vp9', crf: 30, cpu_used: 0 }, cancelBytes);
  check('long cancellation fixture is accepted', cancelUpload.status === 202, { status: cancelUpload.status, id: cancelId });
  let cancelStatus = null;
  const cancelDeadline = Date.now() + 30000;
  while (Date.now() < cancelDeadline) {
    cancelStatus = await request(`/v1/jobs/${cancelId}`);
    if (cancelStatus.status !== 200 || ['running', 'completed', 'failed', 'cancelled'].includes(cancelStatus.json?.status)) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check('long job reached running state before cancellation', cancelStatus?.status === 200 && cancelStatus.json?.status === 'running', cancelStatus?.json);
  const cancelled = await request(`/v1/jobs/${cancelId}`, { method: 'DELETE' });
  check('active job cancellation returns 204', cancelled.status === 204, { status: cancelled.status });
  const cancelledStatus = await request(`/v1/jobs/${cancelId}`);
  check('cancelled job is no longer queryable', cancelledStatus.status === 404, { status: cancelledStatus.status });
  result.jobs.cancelled = { id: cancelId, observedStatus: cancelStatus.json.status, deleteStatus: cancelled.status, subsequentStatus: cancelledStatus.status, expectedRecycleDirectory: `encoder-job-${cancelId}` };

  const idleId = randomUUID();
  const idleUpload = await upload(idleId, { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
  check('idle-expiry job is accepted', idleUpload.status === 202, { status: idleUpload.status, id: idleId });
  await new Promise(resolve => setTimeout(resolve, (idleTimeoutSeconds + 7) * 1000));
  const expiredStatus = await request(`/v1/jobs/${idleId}`);
  check('idle job expires and returns 404', expiredStatus.status === 404, { status: expiredStatus.status });
  result.jobs.expired = { id: idleId, status: expiredStatus.status, waitSeconds: idleTimeoutSeconds + 7, expectedRecycleDirectory: `encoder-job-${idleId}` };

  const ttlId = randomUUID();
  const ttlUpload = await upload(ttlId, { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
  check('TTL-expiry job is accepted', ttlUpload.status === 202, { status: ttlUpload.status, id: ttlId });
  const ttlCompleted = await waitForJob(ttlId);
  check('TTL-expiry job completes before its lifetime expires', ttlCompleted.json?.status === 'completed', ttlCompleted.json);
  const ttlStarted = Date.now();
  let ttlStatus;
  const ttlDeadline = ttlStarted + (jobTtlSeconds + 15) * 1000;
  while (Date.now() < ttlDeadline) {
    ttlStatus = await request(`/v1/jobs/${ttlId}`);
    if (ttlStatus.status === 404) break;
    if (ttlStatus.status !== 200) throw new Error(`TTL-expiry job status request failed: ${ttlStatus.status}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  check('job expires by its total lifetime while status polling keeps it active', ttlStatus?.status === 404,
    { status: ttlStatus?.status, elapsedSeconds: Math.round((Date.now() - ttlStarted) / 1000), configuredTtlSeconds: jobTtlSeconds });
  result.jobs.ttlExpired = { id: ttlId, status: ttlStatus.status, elapsedSeconds: Math.round((Date.now() - ttlStarted) / 1000), expectedRecycleDirectory: `encoder-job-${ttlId}` };

  const capacityIds = [];
  for (let index = 0; index < queueCapacity; index += 1) {
    const capacityId = randomUUID();
    const admitted = await upload(capacityId, { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
    check(`queue capacity job ${index + 1} is accepted`, admitted.status === 202, { status: admitted.status, id: capacityId });
    capacityIds.push(capacityId);
  }
  const overflow = await upload(randomUUID(), { encoder: 'libx264', crf: 23, preset: 'medium' }, source);
  check('job beyond configured queue capacity returns 429', overflow.status === 429, { status: overflow.status });
  result.jobs.capacity = { admitted: capacityIds, overflowStatus: overflow.status };

  await new Promise(resolve => setTimeout(resolve, (idleTimeoutSeconds + 7) * 1000));
  const capacityStatuses = await Promise.all(capacityIds.map(id => request(`/v1/jobs/${id}`)));
  check('queue-capacity jobs expire after the idle timeout', capacityStatuses.every(response => response.status === 404),
    { statuses: capacityStatuses.map(response => response.status) });
  result.jobs.capacity.expiredStatuses = capacityStatuses.map(response => response.status);

  const unknownCancel = await request(`/v1/jobs/${randomUUID()}`, { method: 'DELETE' });
  check('cancel for an unknown job is idempotent and returns 204', unknownCancel.status === 204, { status: unknownCancel.status });

  result.passed = result.assertions.every(assertion => assertion.passed);
  await saveReport();
  console.log(JSON.stringify({ passed: result.passed, assertions: result.assertions.length, savedTo: result.savedTo }, null, 2));
}

main().catch(async error => {
  result.passed = false;
  result.error = String(error?.message || error);
  result.stack = error?.stack || null;
  try { await saveReport(); } catch (saveError) { result.saveError = String(saveError?.message || saveError); }
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
