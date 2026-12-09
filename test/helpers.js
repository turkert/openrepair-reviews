// Test harness: starts the app on Node.js with a fresh database, or points at TEST_URL
// (for example a wrangler dev run) when it is set. Requests keep their own cookie jar.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let base = process.env.TEST_URL || '';
let server = null;

async function start() {
  if (base) return base;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orr-test-'));
  server = require('../server');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return base;
}
function stop() { if (server) server.close(); }

function client() {
  let cookie = '';
  async function req(method, p, body, headers = {}) {
    const h = { Origin: base, ...headers };
    if (cookie) h.Cookie = cookie;
    let payload;
    if (body !== undefined) {
      if (typeof body === 'string') payload = body;
      else { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    }
    const r = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    const data = type.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data, headers: r.headers };
  }
  return { req, get: (p, h) => req('GET', p, undefined, h), post: (p, b, h) => req('POST', p, b, h), put: (p, b) => req('PUT', p, b), del: (p) => req('DELETE', p) };
}

module.exports = { start, stop, client, get base() { return base; } };
