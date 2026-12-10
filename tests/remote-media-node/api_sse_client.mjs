import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const base = new URL(process.env.SMARTCOURSE_SSE_API_URL || 'http://127.0.0.1:28312');
const token = process.env.SMARTCOURSE_SSE_ADMIN_TOKEN;
const readyPath = process.env.SMARTCOURSE_SSE_READY_FILE;
const reportPath = process.env.SMARTCOURSE_SSE_REPORT_FILE;
const timeoutMs = Number(process.env.SMARTCOURSE_SSE_TIMEOUT_MS || 35000);

function writeJson(filePath, value) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function postLogin() {
  const body = Buffer.from(JSON.stringify({ token }));
  return new Promise(resolve => {
    const req = http.request(new URL('/api/v1/auth/admin', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, response => {
      response.resume();
      response.on('end', () => {
        const values = response.headers['set-cookie'] || [];
        const line = (Array.isArray(values) ? values : [values]).find(value => value.startsWith('smartcourse_session='));
        resolve({ status: response.statusCode ?? null, cookie: line ? line.split(';', 1)[0] : null });
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('login_timeout')));
    req.on('error', error => resolve({ status: null, cookie: null, error: error.code || error.message || 'request_error' }));
    req.end(body);
  });
}

async function main() {
  if (!token || !readyPath || !reportPath) throw new Error('SSE test environment is incomplete.');
  const login = await postLogin();
  if (login.status !== 200 || !login.cookie) throw new Error('admin_login_status_' + login.status);

const result = { login_status: login.status, stream_status: null, first_event_received: false, first_keepalive_received: false, stream_closed: false, timeout: false, received_bytes: 0, close_reason: null };
  await new Promise(resolve => {
    let completed = false;
    let timer;
    const finish = (success, reason) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      result.stream_closed = success;
      result.close_reason = reason;
      writeJson(reportPath, result);
      resolve();
    };
    const req = http.get(new URL('/api/v1/access-events', base), { headers: { Cookie: login.cookie } }, response => {
      result.stream_status = response.statusCode ?? null;
      if (response.statusCode !== 200) {
        response.resume();
        response.once('end', () => finish(false, 'unexpected_http_status'));
        return;
      }
      timer = setTimeout(() => {
        result.timeout = true;
        req.destroy(new Error('sse_close_timeout'));
        finish(false, 'timeout');
      }, timeoutMs);
      let streamText = '';
      response.on('data', chunk => {
        result.received_bytes += chunk.length;
        streamText = (streamText + chunk.toString('utf8')).slice(-4096);
        if (!result.first_event_received) {
          result.first_event_received = /(?:^|\r?\n)event:\s*access(?:\r?\n|$)/.test(streamText);
        }
        if (!result.first_keepalive_received) {
          result.first_keepalive_received = /:\s*keep-alive/.test(streamText);
        }
        if (result.first_event_received && result.first_keepalive_received) {
          writeJson(readyPath, {
            stream_status: result.stream_status,
            first_event_received: true,
            first_keepalive_received: true,
            active: true
          });
        }
      });
      response.once('end', () => finish(true, 'end'));
      response.once('close', () => finish(true, 'close'));
    });
    req.setTimeout(timeoutMs, () => {
      result.timeout = true;
      req.destroy(new Error('sse_socket_timeout'));
      finish(false, 'timeout');
    });
    req.on('error', error => {
      if (!completed) finish(false, error.code || 'request_error');
    });
  });
  process.exitCode = result.stream_closed && result.first_event_received && result.first_keepalive_received && !result.timeout ? 0 : 1;
}

main().catch(error => {
  writeJson(reportPath, { error: String(error?.message || error).slice(0, 180) });
  process.exitCode = 1;
});
