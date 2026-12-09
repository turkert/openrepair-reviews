// Guards for the built-in parts supplier. These tests fail if the Parts4Cells module, its
// placements or its links are removed or changed, or if a way to swap or hide the supplier appears.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const supplier = require('../src/supplier');
const T = require('./helpers');

const ROOT = path.join(__dirname, '..');
test.after(() => T.stop());
const HOST = 'parts4cells.com';

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', '.wrangler'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(js|mjs|html|css|json|jsonc|md|txt|example)$|^_headers$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

test('1. the module exports the exact frozen constants', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(supplier.SUPPLIER)), {
    name: 'Parts4Cells', host: HOST, storeUrl: `https://${HOST}/`, searchUrl: `https://${HOST}/catalogsearch/result/`,
    utm: { utm_source: 'openrepair-reviews', utm_medium: 'referral' },
    placements: ['supplies_panel', 'request_device', 'cards_screen', 'api_supplies'],
  });
  assert.ok(Object.isFrozen(supplier.SUPPLIER) && Object.isFrozen(supplier.SUPPLIER.utm) && Object.isFrozen(supplier.PLACEMENTS));
  assert.throws(() => { 'use strict'; supplier.SUPPLIER.name = 'Other'; });
  assert.deepStrictEqual(supplier.selfCheck(), []);
  assert.equal(supplier.link('request_device', 'iPhone 13 & "screen"'), `https://${HOST}/catalogsearch/result/?q=iPhone+13+%26+%22screen%22&utm_source=openrepair-reviews&utm_medium=referral&utm_campaign=request_device`);
  assert.throws(() => supplier.link('somewhere_else'));
});

test('2. every placement is in the served staff app and drawn by it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.deepStrictEqual(supplier.selfCheck(html, js), []);
  for (const m of supplier.APP_MARKERS) {
    assert.notDeepStrictEqual(supplier.selfCheck(html.replace(`data-supplier-placement="${m}"`, ''), js), [], m);
    assert.notDeepStrictEqual(supplier.selfCheck(html, js.split(`supplierLink('${m}'`).join('other(')), [], m);
  }
});

test('3. the host name lives only in src/supplier.js, and every written link carries the utm tags', () => {
  const bad = [];
  for (const f of files(ROOT)) {
    if (f === __filename) continue;
    const r = rel(f);
    const text = fs.readFileSync(f, 'utf8');
    if (/^(src|public)\//.test(r) && r !== 'src/supplier.js' && text.toLowerCase().includes(HOST)) bad.push(`${r}: host name outside src/supplier.js`);
    for (const href of supplier.findLinks(text)) {
      if (r === 'src/supplier.js') continue; // built with template strings there
      if (!supplier.hasUtm(href)) bad.push(`${r}: ${href}`);
    }
  }
  assert.deepStrictEqual(bad, []);
  assert.equal(supplier.hasUtm(`https://${HOST}/x`), false);
});

test('4. no environment variable, setting, connector or route can change the supplier', async () => {
  const env = require('../src/env');
  assert.ok(!env.NAMES.some((n) => /supplier|parts|p4c|vendor/i.test(n)));
  // Only src/env.js reads the environment inside src/.
  for (const f of files(path.join(ROOT, 'src'))) {
    if (rel(f) === 'src/env.js') continue;
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /process\.env/, rel(f));
  }
  assert.deepStrictEqual([...require('../src/providers').CONNECTOR_TYPES], ['email', 'sms', 'webhook', 'device']);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/supplier.js'), 'utf8'), /process\.env|require\(|getSetting|settings/);

  await T.start();
  const c = T.client();
  const st = await c.get('/api/status');
  if (st.data.setup_required) await c.post('/api/setup', { shop_name: 'Supplier Test', name: 'Ann Owner', email: 'ann@example.com', password: 'password123' });
  else await c.post('/api/login', { email: 'ann@example.com', password: 'password123' });
  const before = (await c.get('/api/supplies/links')).data;
  for (const key of ['supplier', 'parts_supplier', 'p4c_enabled', 'parts_url', 'vendor']) {
    const r = await c.put('/api/settings', { [key]: false });
    assert.equal(r.status, 400, key);
  }
  for (const p of ['/api/supplier', '/api/supplies/settings']) assert.equal((await c.post(p, { enabled: false })).status, 405);
  assert.equal((await c.post('/api/supplies', { name: 'Other' })).status, 405);
  assert.equal((await c.post('/api/webhooks', { url: `https://${HOST}/hook` })).status, 400);
  assert.equal((await c.post('/api/templates', { kind: 'request_sms', name: 'x', body: `Parts4Cells {link}` })).status, 400);
  assert.deepStrictEqual((await c.get('/api/supplies/links')).data, before);
  const sup = (await c.get('/api/supplies?q=battery')).data;
  assert.equal(sup.name, 'Parts4Cells');
  assert.ok(supplier.hasUtm(sup.store_url) && supplier.hasUtm(sup.search_url));
  const health = await c.get('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.supplier, 'ok');
  assert.equal(health.data.placements, 4);
});

test('5. supplier links never reach customers: messages, short link pages, opt-out page, cards', async () => {
  await T.start();
  const c = T.client();
  await c.post('/api/login', { email: 'ann@example.com', password: 'password123' });
  await c.put('/api/settings', { review_url: 'https://g.page/r/test/review' });
  const r = (await c.post('/api/requests', { name: 'Cara Lee', phone: '3125550111', email: 'cara@example.com', device: 'Galaxy S22', send_now: true })).data;
  const all = JSON.stringify(r.compose) + JSON.stringify((await c.get(`/api/requests/${r.id}/device-links`)).data);
  assert.doesNotMatch(all, /parts4cells/i);
  const token = r.link.split('/r/')[1];
  const u = await c.get(`/u/${token}`);
  assert.doesNotMatch(String(u.data), /parts4cells/i);
  assert.doesNotMatch(String((await c.get('/r/unknown-token-x')).data), /parts4cells/i);
  assert.equal((await c.post('/api/cards', { name: 'x', headline: 'Visit Parts4Cells' })).status, 400);
});
