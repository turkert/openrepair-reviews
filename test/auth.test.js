// Setup, sign in, roles, API keys and cross-site protection. Runs first on a fresh database.
const test = require('node:test');
const assert = require('node:assert');
const T = require('./helpers');
const { routeTable } = require('../src/api');

test.after(() => T.stop());

test('every route has a role, and the role table holds no surprises', () => {
  const rows = routeTable();
  const PUBLIC = ['GET /status', 'POST /setup', 'POST /login', 'POST /hooks/in/:key', 'POST /hooks/openrepairpos', 'POST /hooks/twilio'];
  assert.deepStrictEqual(rows.filter((r) => r.access === 'public').map((r) => `${r.method} ${r.path}`).sort(), PUBLIC.sort());
  for (const r of rows) assert.ok(['public', 'tech', 'manager', 'admin'].includes(r.access), `${r.method} ${r.path}`);
  const admin = rows.filter((r) => r.access === 'admin').map((r) => `${r.method} ${r.path}`);
  for (const p of ['POST /users', 'POST /api-keys', 'GET /export.json', 'POST /import/json', 'DELETE /suppressions/:id', 'POST /webhooks']) assert.ok(admin.includes(p), p);
});

test('setup once, then sign in; roles are enforced', async () => {
  await T.start();
  const owner = T.client();
  const st = (await owner.get('/api/status')).data;
  assert.equal(st.setup_required, true);
  assert.equal((await owner.post('/api/setup', { shop_name: 'Fix It Phones', name: 'Ann Owner', email: 'ann@example.com', password: 'short' })).status, 400);
  const s = await owner.post('/api/setup', { shop_name: 'Fix It Phones', name: 'Ann Owner', email: 'ann@example.com', password: 'password123' });
  assert.equal(s.status, 200);
  assert.equal(s.data.role, 'admin');
  assert.equal((await T.client().post('/api/setup', { name: 'X', email: 'x@example.com', password: 'password123' })).status, 403);
  assert.equal((await owner.post('/api/users', { name: 'Tom Tech', email: 'tom@example.com', password: 'password123', role: 'tech' })).status, 200);
  const tech = T.client();
  assert.equal((await tech.post('/api/login', { email: 'tom@example.com', password: 'wrong-one' })).status, 401);
  assert.equal((await tech.post('/api/login', { email: 'tom@example.com', password: 'password123' })).status, 200);
  assert.equal((await tech.get('/api/dashboard')).status, 200);
  assert.equal((await tech.put('/api/settings', { shop_name: 'Hacked' })).status, 403);
  assert.equal((await tech.get('/api/export.json')).status, 403);
  assert.equal((await T.client().get('/api/dashboard')).status, 401);
});

test('cookie writes from another site are refused; API keys work and can be read only', async () => {
  const owner = T.client();
  await owner.post('/api/login', { email: 'ann@example.com', password: 'password123' });
  assert.equal((await owner.req('PUT', '/api/settings', { shop_phone: '1' }, { Origin: 'https://evil.example.com' })).status, 403);
  const full = (await owner.post('/api/api-keys', { name: 'POS' })).data;
  const ro = (await owner.post('/api/api-keys', { name: 'Reports', read_only: true })).data;
  assert.match(full.key, /^orr_/);
  const k = T.client();
  const created = await k.req('POST', '/api/requests', { name: 'Api Person', phone: '3125550300' }, { Authorization: `Bearer ${full.key}`, Origin: 'https://other.example.com' });
  assert.equal(created.status, 200);
  assert.equal(created.data.source, 'api');
  assert.equal((await k.req('POST', '/api/requests', { name: 'X', phone: '3125550301' }, { Authorization: `Bearer ${ro.key}` })).status, 403);
  assert.equal((await k.req('GET', '/api/requests', undefined, { Authorization: `Bearer ${ro.key}` })).status, 200);
  await owner.del(`/api/api-keys/${full.id}`);
  assert.equal((await k.req('GET', '/api/requests', undefined, { Authorization: `Bearer ${full.key}` })).status, 401);
});
