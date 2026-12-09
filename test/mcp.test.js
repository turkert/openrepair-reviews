// The MCP server at /mcp: key required, JSON-RPC answers, tools go through the REST API rules.
const test = require('node:test');
const assert = require('node:assert');
const T = require('./helpers');

let owner; let full; let ro; let n = 0;
const rpc = async (key, method, params, extra = {}) => {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra };
  const body = JSON.stringify({ jsonrpc: '2.0', id: ++n, method, ...(params ? { params } : {}) });
  const r = await fetch(`${T.base}/mcp`, { method: 'POST', headers, body });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, data: type.includes('json') ? await r.json() : await r.text() };
};
const call = async (key, name, args) => (await rpc(key, 'tools/call', { name, arguments: args })).data.result;

test.before(async () => {
  await T.start();
  owner = T.client();
  const st = await owner.get('/api/status');
  if (st.data.setup_required) await owner.post('/api/setup', { shop_name: 'Fix It Phones', name: 'Ann Owner', email: 'ann@example.com', password: 'password123' });
  else assert.equal((await owner.post('/api/login', { email: 'ann@example.com', password: 'password123' })).status, 200);
  full = (await owner.post('/api/api-keys', { name: 'Assistant' })).data.key;
  ro = (await owner.post('/api/api-keys', { name: 'Assistant read only', read_only: true })).data.key;
});
test.after(() => T.stop());

test('MCP needs an API key, POST only, and no other site', async () => {
  const none = await rpc('', 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal(none.status, 401);
  assert.equal((await rpc('orr_not_a_real_key', 'ping')).status, 401);
  assert.equal((await fetch(`${T.base}/mcp`)).status, 405);
  assert.equal((await rpc(full, 'ping', null, { Origin: 'https://evil.example.com' })).status, 403);
  const ok = await rpc(full, 'ping');
  assert.equal(ok.status, 200);
  assert.deepStrictEqual(ok.data.result, {});
});

test('initialize, notifications and tools/list', async () => {
  const init = (await rpc(full, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).data.result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.serverInfo.name, 'openrepair-reviews');
  assert.ok(init.capabilities.tools);
  assert.match(init.instructions, /same Google review link/);
  assert.equal((await rpc(full, 'initialize', { protocolVersion: '1999-01-01' })).data.result.protocolVersion, '2025-06-18');
  const note = await fetch(`${T.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${full}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);
  const tools = (await rpc(full, 'tools/list')).data.result.tools;
  const names = tools.map((t) => t.name);
  for (const t of ['get_dashboard', 'create_request', 'list_requests', 'add_review', 'draft_review_reply', 'add_to_do_not_contact']) assert.ok(names.includes(t), t);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.doesNotMatch(`${t.title} ${t.description}`, /[\u2013\u2014]/u, t.name);
    assert.doesNotMatch(JSON.stringify(t), /reward|discount|incentive|5 star review/i, t.name);
  }
  assert.equal((await rpc(full, 'no/such/method')).data.error.code, -32601);
  assert.equal((await rpc(full, 'tools/call', { name: 'nope', arguments: {} })).data.error.code, -32602);
});

test('tools follow the same rules as the REST API', async () => {
  const made = await call(full, 'create_request', { name: 'Mia Mcp', phone: '3125550444', device: 'Pixel 8' });
  assert.ok(!made.isError, JSON.stringify(made));
  assert.equal(made.structuredContent.source, 'api');
  const id = made.structuredContent.id;
  const got = await call(ro, 'get_request', { id });
  assert.equal(got.structuredContent.customer.name, 'Mia Mcp');
  const list = await call(ro, 'list_requests', { q: 'Mia' });
  assert.ok(list.structuredContent.items.some((r) => r.id === id));

  const denied = await call(ro, 'create_request', { name: 'No Way', phone: '3125550445' });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /read only/);

  const bad = await call(full, 'create_request', { name: 'X', reward: 'free case' });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /Unknown argument reward/);
  assert.equal((await call(full, 'get_request', { id: 'abc' })).isError, true);
  assert.equal((await call(full, 'get_request', { id: 999999 })).isError, true);

  const stop = await call(full, 'stop_request', { id });
  assert.ok(!stop.isError, JSON.stringify(stop));
  assert.equal((await call(full, 'get_request', { id })).structuredContent.status, 'stopped');

  assert.equal((await call(full, 'add_to_do_not_contact', {})).isError, true);
  assert.ok(!(await call(full, 'add_to_do_not_contact', { phone: '3125550446' })).isError);
  const blocked = await call(full, 'create_request', { name: 'Blocked Person', phone: '312-555-0446' });
  assert.equal(blocked.structuredContent.status, 'stopped');
  assert.equal(blocked.structuredContent.stopped_reason, 'opted_out');

  const review = await call(full, 'add_review', { rating: 5, author_name: 'Lee Park', body: 'Fast screen fix.' });
  assert.ok(!review.isError, JSON.stringify(review));
  const draft = await call(full, 'draft_review_reply', { id: review.structuredContent.id });
  assert.ok(!draft.isError, JSON.stringify(draft));
  assert.match(draft.structuredContent.reply_text, /Lee/);
  const posted = await call(full, 'save_review_reply', { id: review.structuredContent.id, reply_status: 'posted' });
  assert.equal(posted.structuredContent.reply_status, 'posted');

  assert.ok(!(await call(full, 'record_rating', { rating: 4.8, review_count: 120 })).isError);
  assert.equal((await call(ro, 'record_rating', { rating: 4.8, review_count: 120 })).isError, true);
  const dash = await call(ro, 'get_dashboard', { days: 7 });
  assert.equal(dash.structuredContent.days, 7);
  const tpl = await call(ro, 'list_templates', {});
  assert.ok(!tpl.isError && tpl.structuredContent);
});
