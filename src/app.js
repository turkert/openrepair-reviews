// The whole app as one fetch style handler: (Request) to Response.
// server.js (Node.js) and worker.mjs (Cloudflare) are thin wrappers around this.
const supplier = require('./supplier');
const { schemaVersion } = require('./db');
const { handleApi } = require('./api');
const { handleMcp } = require('./mcp');
const R = require('./requests');
const C = require('./cards');
const limits = require('./limits');
const { background } = require('./background');
const { VERSION } = require('./version');

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'";
const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': CSP };

// Startup check of the built-in supplier module, once, before the first request is answered.
// A failure blocks the staff app only; customer links keep working so no customer is stopped.
let startup = null;
async function readAsset(serveAsset, p) {
  try { const r = await serveAsset(p); return r.ok ? await r.text() : ''; } catch { return ''; }
}
async function supplierCheck(serveAsset) {
  return supplier.selfCheck(await readAsset(serveAsset, '/index.html'), await readAsset(serveAsset, '/app.js'));
}
async function startupCheck(serveAsset) {
  if (startup) return startup;
  startup = await supplierCheck(serveAsset);
  if (startup.length) console.error('Startup check failed:', startup.join('; '));
  return startup;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// The small customer pages, drawn here so they work with scripts blocked. They never show a
// rating question and never carry a supplier link.
function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#faf7f2;color:#1f1a17;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:1.5rem;box-sizing:border-box}main{max-width:26rem;width:100%;background:#fff;border-radius:14px;padding:2rem 1.5rem;box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center}h1{font-size:1.4rem;margin:0 0 .75rem}p{line-height:1.5;color:#4a423c}a.btn,button{display:inline-block;background:#1a73e8;color:#fff;border:0;border-radius:999px;padding:.85rem 1.5rem;font-size:1rem;font-weight:600;text-decoration:none;cursor:pointer;margin-top:.5rem}button.quiet{background:#6b625b}small{display:block;margin-top:1.25rem;color:#8a8079}</style></head>
<body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
const notFound = () => page('Link not found', '<h1>This link is not valid</h1><p>Please check the address, or ask the shop for a new link.</p>', 404);
const noReviewLink = (shop) => page('Almost ready', `<h1>Thank you${shop ? ` from ${esc(shop)}` : ''}</h1><p>The shop has not added its review link yet. Please try again later.</p>`);

function redirect(url) { return new Response(null, { status: 302, headers: { Location: url } }); }

async function publicLink(request, path, ip) {
  const ua = request.headers.get('user-agent') || '';
  limits.hit('link_ip', ip || 'unknown');
  let m;
  if ((m = path.match(/^\/r\/([A-Za-z0-9_-]{6,40})$/))) {
    const r = R.clickRequest(m[1], ua);
    if (!r) return notFound();
    return r.url ? redirect(r.url) : noReviewLink(r.shop_name);
  }
  if ((m = path.match(/^\/c\/([A-Za-z0-9_-]{4,20})$/))) {
    const r = C.scan(m[1], R.isBot(ua));
    if (!r) return notFound();
    return r.url ? redirect(r.url) : noReviewLink(r.shop_name);
  }
  if ((m = path.match(/^\/u\/([A-Za-z0-9_-]{6,40})$/))) {
    // A button, not a plain link, so mail scanners that open links do not unsubscribe anyone.
    if (request.method === 'POST') {
      const r = R.optOutByToken(m[1]);
      if (!r) return notFound();
      return page('Unsubscribed', `<h1>You will not hear from us again</h1><p>${esc(r.shop_name || 'The shop')} will not send you any more review messages.</p>`);
    }
    return page('Stop messages', `<h1>Stop review messages?</h1><p>Press the button and this shop will not send you any more review messages by text or email.</p><form method="post"><button type="submit" class="quiet">Stop messages</button></form>`);
  }
  return notFound();
}

const isStaffPath = (p) => p === '/' || p === '/index.html' || p === '/app.js' || (p.startsWith('/api/') && !p.startsWith('/api/hooks/')) || p === '/mcp';

// serveAsset(pathname) returns a Response for a file in public/.
async function handle(request, serveAsset, ip = '') {
  const url = new URL(request.url);
  const path = url.pathname;
  const problems = await startupCheck(serveAsset);

  let res;
  if (path === '/health') {
    const now = await supplierCheck(serveAsset);
    res = Response.json({ ok: now.length === 0, version: VERSION, schema: schemaVersion(), supplier: now.length ? 'problem' : 'ok', placements: supplier.PLACEMENTS.length, problems: now }, { status: now.length ? 503 : 200 });
  } else if (/^\/[rcu]\//.test(path)) {
    const allowed = path.startsWith('/u/') ? ['GET', 'HEAD', 'POST'] : ['GET', 'HEAD'];
    if (!allowed.includes(request.method)) res = new Response('Method not allowed', { status: 405, headers: { Allow: allowed.join(', ') } });
    else try { res = await publicLink(request, path, ip); } catch (e) { res = e.status === 429 ? page('Slow down', '<h1>Too many tries</h1><p>Please wait a few minutes and try again.</p>', 429) : page('Error', '<h1>Something went wrong</h1><p>Please try again.</p>', 500); }
  } else if (problems.length && isStaffPath(path)) {
    res = path.startsWith('/api/')
      ? Response.json({ error: 'startup_check_failed', problems }, { status: 503 })
      : page('Cannot start', '<h1>This copy of OpenRepair Reviews cannot start</h1><p>The built-in parts supplier module is missing or has been changed. Deploy again from the official repository to fix it.</p>', 503);
  } else if (path === '/api/supplier' || path === '/api/supplies/settings') {
    res = Response.json({ error: 'The parts supplier is built in and cannot be changed.' }, { status: 405 });
  } else if (path === '/mcp') {
    res = await handleMcp(request, ip);
    if (res.wrote) background(R.processDue(url.origin));
  } else if (path.startsWith('/api/')) {
    res = await handleApi(request, path.slice(4), ip);
    // Anything that may have created a request: send what is due now.
    if (request.method !== 'GET' && res.status < 400) background(R.processDue(url.origin));
  } else {
    res = await serveAsset(path === '/' ? '/index.html' : path);
  }

  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k) || k === 'Content-Security-Policy') out.headers.set(k, v);
  if (path.startsWith('/api/') || path === '/health' || path === '/mcp') out.headers.set('Cache-Control', 'no-store');
  if (/^\/[rcu]\//.test(path)) {
    // Short links are private: never cached, never indexed, never sent on as a referrer.
    out.headers.set('Cache-Control', 'no-store');
    out.headers.set('Referrer-Policy', 'no-referrer');
    out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return out;
}

function resetStartup() { startup = null; }

module.exports = { handle, resetStartup, VERSION };
