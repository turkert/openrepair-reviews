// REST API used by the staff app (cookie session) and by integrations (Authorization: Bearer orr_...).
// Framework free: takes a standard Request, returns a standard Response, so it runs on Node.js and
// Cloudflare. Same shape as OpenRepairPOS: add(method, path, role, handler), JSON in and out,
// errors as { error } with a status code. Role is the lowest role allowed.
const crypto = require('node:crypto');
const A = require('./auth');
const limits = require('./limits');
const S = require('./settings');
const T = require('./templates');
const R = require('./requests');
const C = require('./cards');
const RV = require('./reviews');
const ST = require('./stats');
const X = require('./transfer');
const H = require('./inbound');
const W = require('./webhooks');
const P = require('./providers');
const supplier = require('./supplier');
const audit = require('./audit');
const { env } = require('./env');
const { tx } = require('./db');
const { AppError, friendlyError } = require('./errors');
const { VERSION } = require('./version');
const QR = require('../public/qr.js');

const COOKIE = 'orr_session';
const routes = [];
// opts.raw: the handler gets the body as text in c.raw (signed hooks, Twilio forms).
const add = (method, path, access, fn, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, path, re, keys, access, fn, raw: !!opts.raw });
};

const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// ---- public (no login)
add('GET', '/status', 'public', () => ({
  setup_required: A.needsSetup(),
  setup_code_required: A.needsSetup() && !!env('SETUP_CODE'),
  shop_name: S.setting('shop_name') || '',
  version: VERSION,
}));
add('POST', '/setup', 'public', (c) => {
  limits.hit('setup_ip', c.ip);
  if (!A.needsSetup()) throw new AppError('This shop is already set up', 403);
  if (env('SETUP_CODE') && !sameText(c.body.setup_code || '', env('SETUP_CODE'))) throw new AppError('Wrong setup code', 403);
  const { shop_name, name, email, password } = c.body;
  const u = tx(() => {
    if (!A.needsSetup()) throw new AppError('This shop is already set up', 403);
    const user = A.saveUser({ name, email, password, role: 'admin' }, null, { name: 'setup' });
    S.updateSettings({ ...(shop_name ? { shop_name } : {}), base_url: c.origin }, user);
    return user;
  });
  c.login(u.id);
  return u;
});
add('POST', '/login', 'public', (c) => { const u = A.login(c.body.email, c.body.password, c.ip); c.login(u.id); return u; });
add('POST', '/logout', 'tech', (c) => { if (c.user.id) A.endSessions(c.user.id); c.logout(); return { ok: true }; });

// ---- inbound hooks (public, checked by key or signature, rate limited per address)
add('POST', '/hooks/in/:key', 'public', (c) => { limits.hit('hook_ip', c.ip); return H.generic(c.params.key, c.body, c.origin); });
add('POST', '/hooks/openrepairpos', 'public', (c) => { limits.hit('hook_ip', c.ip); return H.openRepairPos(c.raw, c.headers.get('x-openrepairpos-signature'), c.origin); }, { raw: true });
add('POST', '/hooks/twilio', 'public', (c) => {
  limits.hit('hook_ip', c.ip);
  const params = Object.fromEntries(new URLSearchParams(c.raw));
  return { xml: H.twilio(c.url, params, c.headers.get('x-twilio-signature')) };
}, { raw: true });

// ---- signed in
add('GET', '/me', 'tech', (c) => c.user);
add('GET', '/dashboard', 'tech', (c) => ST.dashboard(c.query));
add('GET', '/settings', 'tech', () => ({ ...S.getSettings(), sending: P.status() }));
add('PUT', '/settings', 'manager', (c) => S.updateSettings(c.body, c.who));
add('GET', '/users', 'tech', () => A.listUsers());
add('POST', '/users', 'admin', (c) => A.saveUser(c.body, null, c.who));
add('PUT', '/users/:id', 'admin', (c) => { const u = A.saveUser(c.body, c.id, c.who); if (c.user.id === c.id) c.login(c.id); return u; });
add('GET', '/api-keys', 'admin', () => A.listApiKeys());
add('POST', '/api-keys', 'admin', (c) => A.createApiKey(c.body, c.who));
add('DELETE', '/api-keys/:id', 'admin', (c) => A.revokeApiKey(c.id, c.who));
add('GET', '/audit', 'manager', (c) => audit.list(c.query));

// ---- the built-in parts supplier (read only)
add('GET', '/supplies', 'tech', (c) => supplier.supplies(c.query.q));
add('GET', '/supplies/links', 'tech', () => supplier.placementData());

// ---- review requests and customers
add('GET', '/requests', 'tech', (c) => R.listRequests(c.query));
add('POST', '/requests', 'tech', (c) => R.createRequest(c.body, c.user.api_key_id ? 'api' : 'manual', c.who, c.origin));
add('GET', '/requests/:id', 'tech', (c) => R.getRequest(c.id, c.origin));
add('GET', '/requests/:id/device-links', 'tech', (c) => R.deviceLinks(c.id, c.origin));
add('POST', '/requests/:id/sent-on-device', 'tech', (c) => R.markSentOnDevice(c.id, c.body, c.who, c.origin));
add('POST', '/requests/:id/done', 'tech', (c) => R.setStatus(c.id, 'done', c.who, c.origin));
add('POST', '/requests/:id/stop', 'tech', (c) => R.setStatus(c.id, 'stop', c.who, c.origin));
add('POST', '/requests/:id/retry', 'tech', (c) => R.setStatus(c.id, 'retry', c.who, c.origin));
add('POST', '/process', 'manager', (c) => R.processDue(c.origin));
add('GET', '/customers', 'tech', (c) => R.listCustomers(c.query));
add('GET', '/customers/:id', 'tech', (c) => R.getCustomer(c.id));
add('PUT', '/customers/:id', 'tech', (c) => R.updateCustomer(c.id, c.body, c.who));
add('DELETE', '/customers/:id', 'manager', (c) => R.deleteCustomer(c.id, c.who));
add('POST', '/customers/:id/opt-out', 'tech', (c) => { const cu = R.getCustomer(c.id); return R.suppress({ phone: cu.phone, email: cu.email }, 'staff', c.who); });
add('GET', '/suppressions', 'tech', () => R.listSuppressions());
add('POST', '/suppressions', 'tech', (c) => R.suppress(c.body, 'staff', c.who));
add('DELETE', '/suppressions/:id', 'admin', (c) => R.unsuppress(c.id, c.who));

// ---- templates
add('GET', '/templates', 'tech', () => T.list());
add('POST', '/templates', 'manager', (c) => T.save(c.body, null, c.who));
add('PUT', '/templates/:id', 'manager', (c) => T.save(c.body, c.id, c.who));
add('DELETE', '/templates/:id', 'manager', (c) => T.remove(c.id, c.who));
add('POST', '/templates/check', 'manager', (c) => { T.check(c.body.kind, c.body.body, c.body.subject); return { ok: true }; });

// ---- counter cards
add('GET', '/cards', 'tech', (c) => C.list({ archived: c.query.archived === '1' }));
add('POST', '/cards', 'manager', (c) => C.save(c.body, null, c.who, c.origin));
add('GET', '/cards/:id', 'tech', (c) => C.getCard(c.id, c.origin));
add('PUT', '/cards/:id', 'manager', (c) => C.save(c.body, c.id, c.who, c.origin));
add('GET', '/cards/:id/qr.svg', 'tech', (c) => ({ svg: QR.toSvg(C.getCard(c.id, c.origin).link, { level: 'M' }) }));

// ---- reviews, reply drafting and ratings
add('GET', '/reviews', 'tech', (c) => RV.list(c.query));
add('POST', '/reviews', 'tech', (c) => RV.add(c.body, c.who));
add('POST', '/reviews/:id/draft', 'tech', (c) => RV.draft(c.id, c.body, c.who));
add('PUT', '/reviews/:id', 'tech', (c) => RV.update(c.id, c.body, c.who));
add('DELETE', '/reviews/:id', 'manager', (c) => RV.remove(c.id, c.who));
add('GET', '/ratings', 'tech', () => RV.snapshots());
add('POST', '/ratings', 'manager', (c) => RV.addSnapshot(c.body, c.who));

// ---- connections: hooks, outbound webhooks, import and export
add('GET', '/hooks', 'manager', (c) => H.hookInfo(c.origin));
add('POST', '/hooks/key', 'admin', (c) => ({ generic_url: `${R.baseUrl(c.origin)}/api/hooks/in/${H.newHookKey(c.who)}` }));
add('GET', '/webhooks', 'admin', () => ({ events: W.EVENTS.filter((e) => e !== 'test'), webhooks: W.list(), deliveries: W.deliveries(), signed: !!env('WEBHOOK_SECRET') }));
add('POST', '/webhooks', 'admin', (c) => W.save(c.body, null, c.who));
add('PUT', '/webhooks/:id', 'admin', (c) => W.save(c.body, c.id, c.who));
add('DELETE', '/webhooks/:id', 'admin', (c) => W.remove(c.id, c.who));
add('POST', '/webhooks/test', 'admin', () => { W.emit('test', { message: 'Test event from OpenRepair Reviews', shop: S.setting('shop_name') }); return { ok: true }; });
add('POST', '/import/csv', 'manager', (c) => X.importCsv(c.body, c.who, c.origin));
add('POST', '/import/json', 'admin', (c) => X.importAll(c.body, c.who));
add('GET', '/export.json', 'admin', (c) => ({ file: X.exportAll(c.who), filename: 'openrepair-reviews-export.json' }));
add('GET', '/export/:table', 'manager', (c) => ({ csv: X.exportCsv(c.params.table.replace(/\.csv$/, ''), c.who), filename: `${c.params.table.replace(/\.csv$/, '')}.csv` }));

const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers });
function respond(out, headers) {
  if (out && typeof out.xml === 'string') return new Response(out.xml, { status: 200, headers: { ...headers, 'Content-Type': 'text/xml; charset=utf-8' } });
  if (out && typeof out.csv === 'string') return new Response(out.csv, { status: 200, headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${out.filename.replace(/[^A-Za-z0-9._-]/g, '')}"` } });
  if (out && out.file && out.filename) return new Response(JSON.stringify(out.file, null, 2), { status: 200, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${out.filename}"` } });
  return json(out, 200, headers);
}

// Cookie signed writes must come from our own pages (CSRF protection), as in OpenRepairPOS.
function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin) { try { return new URL(origin).host === url.host; } catch { return false; } }
  const site = request.headers.get('sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}
const cookieOf = (req, name) => (req.headers.get('cookie') || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(name + '='))?.slice(name.length + 1);

async function handleApi(request, path, ip = '') {
  const url = new URL(request.url);
  const route = routes.find((r) => r.method === request.method && r.re.test(path));
  if (!route) {
    await request.arrayBuffer().catch(() => {});
    return routes.some((r) => r.re.test(path)) ? json({ error: 'method_not_allowed' }, 405) : json({ error: 'not_found' }, 404);
  }
  const headers = {};
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  let params;
  try { params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(path.match(route.re)[i + 1])])); } catch { return json({ error: 'Bad request' }, 400); }
  const c = {
    params, ip, body: {}, query: Object.fromEntries(url.searchParams), origin: url.origin, url: request.url, headers: request.headers,
    login: (id) => { headers['Set-Cookie'] = `${COOKIE}=${encodeURIComponent(A.makeSession(id))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}${secure}`; },
    logout: () => { headers['Set-Cookie'] = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`; },
  };
  c.id = Number(params.id);
  try {
    if (!['GET', 'HEAD'].includes(request.method)) {
      const text = await request.text();
      if (text.length > 5e6) throw new AppError('Request too large', 413);
      if (route.raw) c.raw = text;
      else if (text) {
        try { c.body = JSON.parse(text); } catch { throw new AppError('Invalid JSON'); }
        if (!c.body || typeof c.body !== 'object' || Array.isArray(c.body)) throw new AppError('Send a JSON object');
      }
    }
    if (route.access !== 'public') {
      const auth = request.headers.get('authorization') || '';
      const bearer = auth.startsWith('Bearer ');
      let cookie = ''; try { cookie = decodeURIComponent(cookieOf(request, COOKIE) || ''); } catch { cookie = ''; }
      c.user = bearer ? A.checkApiKey(auth.slice(7).trim()) : A.readSession(cookie);
      if (!c.user) return json({ error: 'Not signed in' }, 401);
      if (c.user.read_only && request.method !== 'GET') return json({ error: 'This API key is read only' }, 403);
      if (A.RANK[c.user.role] < A.RANK[route.access]) return json({ error: `Requires ${route.access} role` }, 403);
      if (!bearer && request.method !== 'GET' && !sameOrigin(request, url)) return json({ error: 'Cross-site request blocked' }, 403);
      c.who = { ...c.user, ip };
      S.rememberBaseUrl(url.origin);
    } else if (request.method !== 'GET' && !path.startsWith('/hooks/') && !sameOrigin(request, url)) return json({ error: 'Cross-site request blocked' }, 403);
    return respond(await route.fn(c), headers);
  } catch (e) {
    const f = friendlyError(e);
    if (!f) { console.error('API error on', request.method, path, e && e.message); return json({ error: 'Server error' }, 500); }
    return json({ error: f.message }, f.status || 400, f.headers || {});
  }
}

const routeTable = () => routes.map((r) => ({ method: r.method, path: r.path, access: r.access }));

module.exports = { handleApi, routeTable, COOKIE };
