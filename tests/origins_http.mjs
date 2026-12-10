import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fileDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiBase = new URL(process.env.SMARTCOURSE_API_BASE_URL || 'http://127.0.0.1:18312');
const primaryOrigin = process.env.SMARTCOURSE_PRIMARY_ORIGIN || 'http://172.25.23.198:18300';
const configuredOrigins = (process.env.SMARTCOURSE_ALLOWED_ORIGINS || [
  primaryOrigin,
  'http://192.168.234.198:18300',
  'https://sc.nwafu.edu.cn',
  'https://sc.moenet.top'
].join(',')).split(',').map(value => value.trim()).filter(Boolean);
if (!configuredOrigins.includes(primaryOrigin)) configuredOrigins.unshift(primaryOrigin);
const adminToken = process.env.SMARTCOURSE_ADMIN_TOKEN;
const unknownInternalHost = process.env.SMARTCOURSE_UNKNOWN_INTERNAL_HOST || 'mooc-api-1:18300';
const reportPath = path.resolve(process.env.SMARTCOURSE_ORIGIN_REPORT || path.join(fileDirectory, '.local', 'origins-http-report.json'));
const timeoutMs = Number(process.env.SMARTCOURSE_ORIGIN_TIMEOUT_MS || 10000);
const results = [];
const failures = [];

function record(name, passed, details = {}) {
  const result = { name, passed, ...details };
  results.push(result);
  if (!passed) failures.push(name);
}

function request(method, requestPath, options = {}) {
  const target = new URL(requestPath, apiBase);
  const client = target.protocol === 'https:' ? https : http;
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (options.origin !== undefined) headers.Origin = options.origin;
  if (options.host !== undefined) headers.Host = options.host;
  if (options.cookie) headers.Cookie = options.cookie;
  let body;
  if (options.body !== undefined) {
    body = Buffer.from(JSON.stringify(options.body));
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = body.length;
  }
  return new Promise(resolve => {
    const req = client.request(target, { method, headers, timeout: timeoutMs }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode ?? null,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('timeout', () => req.destroy(new Error('request_timeout')));
    req.on('error', error => resolve({ status: null, headers: {}, body: '', error: error.code || error.message || 'request_error' }));
    if (body) req.write(body);
    req.end();
  });
}

function jsonBody(response) {
  try { return JSON.parse(response.body); } catch { return null; }
}

function sessionCookie(response) {
  const values = response.headers['set-cookie'] || [];
  const line = (Array.isArray(values) ? values : [values]).find(value => value.startsWith('smartcourse_session='));
  return line ? line.split(';', 1)[0] : null;
}

function cookieSecure(response) {
  const values = response.headers['set-cookie'] || [];
  const line = (Array.isArray(values) ? values : [values]).find(value => value.startsWith('smartcourse_session='));
  return line ? /;\s*Secure(?:;|$)/i.test(line) : null;
}

async function login(origin, host) {
  const response = await request('POST', '/api/v1/auth/admin', {
    ...(origin === undefined ? {} : { origin }),
    ...(host === undefined ? {} : { host }),
    body: { token: adminToken }
  });
  const cookie = sessionCookie(response);
  return { response, cookie, secure: cookieSecure(response), origin, host };
}

async function logout(session, label) {
  if (!session.cookie) return;
  const response = await request('POST', '/api/v1/auth/logout', {
    ...(session.origin === undefined ? {} : { origin: session.origin }),
    ...(session.host === undefined ? {} : { host: session.host }),
    cookie: session.cookie,
    body: {}
  });
  record(label + ' logout revokes session', response.status === 204, { status: response.status });
  const me = await request('GET', '/api/v1/me', {
    ...(session.origin === undefined ? {} : { origin: session.origin }),
    ...(session.host === undefined ? {} : { host: session.host }),
    cookie: session.cookie
  });
  record(label + ' session is rejected after logout', me.status === 401, { status: me.status });
}

async function main() {
  if (!adminToken) throw new Error('SMARTCOURSE_ADMIN_TOKEN is required.');
  const health = await request('GET', '/api/v1/health');
  record('API health endpoint responds', health.status === 200, { status: health.status, error: health.error });

  const activeSessions = [];
  let primaryMfaFlags = null;
  try {
    for (const origin of configuredOrigins) {
      const session = await login(origin);
      if (session.cookie) activeSessions.push(session);
      record('admin login accepts configured origin ' + origin,
        session.response.status === 200 && !!session.cookie,
        { status: session.response.status, cookie_secure: session.secure });
      const expectedSecure = origin.startsWith('https://');
      record('session cookie Secure flag follows origin scheme ' + origin,
        session.secure === expectedSecure,
        { cookie_secure: session.secure, expected_secure: expectedSecure });
      if (session.cookie) {
        const me = await request('GET', '/api/v1/me', { origin, cookie: session.cookie });
        const identity = jsonBody(me)?.user;
        record('authenticated session accepts origin ' + origin,
          me.status === 200 && identity?.platform_role === 'admin',
          { status: me.status, role: identity?.platform_role ?? null });
        const mfa = await request('GET', '/api/v1/me/mfa', { origin, cookie: session.cookie });
        const mfaBody = jsonBody(mfa);
        const secureOrigin = origin.startsWith('https://');
        const mfaFlags = {
          required: mfaBody?.required ?? null,
          totp_available: mfaBody?.totp_available ?? null,
          passkey_available: mfaBody?.passkey_available ?? null
        };
        if (origin === primaryOrigin) primaryMfaFlags = mfaFlags;
        record('MFA endpoints select configured origin ' + origin,
          mfa.status === 200 && mfaBody?.passkey_available === secureOrigin,
          { status: mfa.status, ...mfaFlags, expected_passkey_available: secureOrigin });
      }
      const preflight = await request('OPTIONS', '/api/v1/attendance/network-proof', {
        origin,
        headers: {
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type'
        }
      });
      record('attendance preflight returns exact CORS origin ' + origin,
        preflight.status === 204 && preflight.headers['access-control-allow-origin'] === origin &&
          String(preflight.headers.vary || '').split(',').map(value => value.trim().toLowerCase()).includes('origin'),
        { status: preflight.status, allow_origin_matches: preflight.headers['access-control-allow-origin'] === origin });
    }

    const noOrigin = await login(undefined);
    if (noOrigin.cookie) activeSessions.push(noOrigin);
    record('admin login remains compatible without Origin', noOrigin.response.status === 200 && !!noOrigin.cookie,
      { status: noOrigin.response.status, cookie_secure: noOrigin.secure });
    if (noOrigin.cookie) {
      const internalMfa = await request('GET', '/api/v1/me/mfa', { host: unknownInternalHost, cookie: noOrigin.cookie });
      const internalMfaBody = jsonBody(internalMfa);
      const internalMfaFlags = {
        required: internalMfaBody?.required ?? null,
        totp_available: internalMfaBody?.totp_available ?? null,
        passkey_available: internalMfaBody?.passkey_available ?? null
      };
      const expectedPrimaryPasskey = primaryOrigin.startsWith('https://');
      record('MFA without Origin falls back to PUBLIC_URL for unknown internal Host',
        internalMfa.status === 200 && JSON.stringify(internalMfaFlags) === JSON.stringify(primaryMfaFlags) &&
          internalMfaFlags.passkey_available === expectedPrimaryPasskey,
        { status: internalMfa.status, ...internalMfaFlags, expected_primary_passkey: expectedPrimaryPasskey,
          matches_primary_features: JSON.stringify(internalMfaFlags) === JSON.stringify(primaryMfaFlags) });

      const internalSso = await request('GET', '/api/v1/auth/cas?source=origin-test', { host: unknownInternalHost });
      record('CAS without Origin accepts unknown internal Host and uses primary behavior',
        internalSso.status !== 403,
        { status: internalSso.status });
    }

    const httpsAlias = configuredOrigins.find(origin => origin.startsWith('https://') && origin !== primaryOrigin) ||
      configuredOrigins.find(origin => origin.startsWith('https://'));
    if (httpsAlias) {
      const aliasHost = new URL(httpsAlias).host;
      const hostSession = await login(undefined, aliasHost);
      if (hostSession.cookie) activeSessions.push(hostSession);
      record('no-Origin request selects trusted HTTPS Host alias',
        hostSession.response.status === 200 && !!hostSession.cookie && hostSession.secure === true,
        { status: hostSession.response.status, cookie_secure: hostSession.secure });
      if (hostSession.cookie) {
        const mfa = await request('GET', '/api/v1/me/mfa', { host: aliasHost, cookie: hostSession.cookie });
        const mfaBody = jsonBody(mfa);
        record('MFA selects trusted HTTPS Host alias without Origin',
          mfa.status === 200 && mfaBody?.passkey_available === true,
          { status: mfa.status, passkey_available: mfaBody?.passkey_available ?? null });
      }

      const sso = await request('GET', '/api/v1/auth/cas?source=origin-test&return_to=%2F', { origin: httpsAlias });
      const location = String(sso.headers.location || '');
      const expectedPrefix = primaryOrigin + '/api/v1/auth/cas?';
      record('SSO from HTTPS alias redirects to primary origin',
        sso.status >= 300 && sso.status < 400 && location.startsWith(expectedPrefix) && location.includes('source=origin-test'),
        { status: sso.status, redirect_to_primary: location.startsWith(expectedPrefix) });

      if (hostSession.cookie) {
        const duplicateMfa = await request('GET', '/api/v1/me/mfa', {
          headers: { Origin: [httpsAlias, httpsAlias] },
          cookie: hostSession.cookie
        });
        record('MFA rejects repeated Origin headers', duplicateMfa.status === 403, { status: duplicateMfa.status });
      }
    }

    const rejectedOrigins = [
      'null',
      'https://sc.nwafu.edu.cn.attacker.example',
      '*',
      primaryOrigin + '/path',
      primaryOrigin.replace('://', '://user@'),
      primaryOrigin.replace(/:\d+$/, ':18301')
    ];
    for (const origin of rejectedOrigins) {
      const response = await request('POST', '/api/v1/auth/admin', { origin, body: { token: adminToken } });
      record('admin login rejects unconfigured Origin ' + origin, response.status === 403 && !sessionCookie(response), { status: response.status });
      const preflight = await request('OPTIONS', '/api/v1/attendance/network-proof', {
        origin,
        headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
      });
      record('attendance CORS rejects unconfigured Origin ' + origin,
        preflight.status === 403 && !preflight.headers['access-control-allow-origin'],
        { status: preflight.status, allow_origin_present: !!preflight.headers['access-control-allow-origin'] });
    }

    const primary = configuredOrigins[0];
    const duplicateAttendance = await request('OPTIONS', '/api/v1/attendance/network-proof', {
      headers: {
        Origin: [primary, primary],
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });
    record('attendance CORS rejects repeated Origin headers', duplicateAttendance.status === 403,
      { status: duplicateAttendance.status });
  } finally {
    for (const session of activeSessions.reverse()) await logout(session, 'admin test session');
  }

  const report = {
    api_base: apiBase.origin,
    primary_origin: primaryOrigin,
    configured_origins: configuredOrigins,
    passed: results.filter(result => result.passed).length,
    failed: failures.length,
    failures,
    results
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (failures.length) process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write(String(error?.message || error).replace(adminToken || '\u0000', '[redacted]') + '\n');
  process.exitCode = 1;
});
