// Outbound webhooks: the shop's own URLs get a JSON post for each event, signed with
// X-OpenRepair-Reviews-Signature (HMAC SHA-256 of the body with WEBHOOK_SECRET) when it is set.
// Three tries per delivery; every delivery is logged for 30 days. Payloads hold ids and the
// fields the shop already has; nothing goes anywhere the shop did not add here.
const { all, get, run } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const { env } = require('./env');
const { signBody } = require('./signature');
const { background } = require('./background');
const audit = require('./audit');

const EVENTS = ['request.created', 'request.sent', 'request.clicked', 'request.stopped', 'customer.opted_out', 'card.scanned', 'test'];

function list() {
  return all('SELECT * FROM webhooks ORDER BY id').map((w) => ({ ...w, active: !!w.active, events: JSON.parse(w.events) }));
}
function save(body, id, who) {
  const url = String(body.url || '').trim();
  if (!/^https:\/\/[^\s]+$/i.test(url)) throw new AppError('A webhook URL must start with https://');
  if (/parts4cells/i.test(url)) throw new AppError('The parts supplier is built in and cannot be changed');
  const events = (Array.isArray(body.events) && body.events.length ? body.events : ['*']).map(String);
  const bad = events.filter((e) => e !== '*' && !EVENTS.includes(e));
  if (bad.length) throw new AppError(`Unknown event ${bad[0]}. Use ${EVENTS.filter((e) => e !== 'test').join(', ')} or *`);
  if (id) {
    if (!get('SELECT 1 FROM webhooks WHERE id = ?', id)) throw new AppError('Webhook not found', 404);
    run('UPDATE webhooks SET url = ?, events = ?, active = ? WHERE id = ?', url, JSON.stringify(events), body.active !== false, id);
  } else id = run('INSERT INTO webhooks (url, events, active, created_at) VALUES (?, ?, ?, ?)', url, JSON.stringify(events), body.active !== false, new Date(now()).toISOString()).lastInsertRowid;
  audit.log('webhook.saved', who, { webhook_id: id });
  return list().find((w) => w.id === id);
}
function remove(id, who) {
  if (!get('SELECT 1 FROM webhooks WHERE id = ?', id)) throw new AppError('Webhook not found', 404);
  run('DELETE FROM webhook_deliveries WHERE webhook_id = ?', id);
  run('DELETE FROM webhooks WHERE id = ?', id);
  audit.log('webhook.deleted', who, { webhook_id: id });
  return { ok: true };
}
const deliveries = () => all('SELECT * FROM webhook_deliveries ORDER BY id DESC LIMIT 200');

async function deliver(hook, event, payload) {
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'OpenRepair-Reviews-Webhook' };
  if (env('WEBHOOK_SECRET')) headers['X-OpenRepair-Reviews-Signature'] = signBody(env('WEBHOOK_SECRET'), body);
  const at = new Date(now()).toISOString();
  const id = run('INSERT INTO webhook_deliveries (webhook_id, event, status, attempts, at) VALUES (?, ?, ?, 0, ?)', hook.id, event, 'pending', at).lastInsertRowid;
  let error = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(hook.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
      if (r.ok) { run('UPDATE webhook_deliveries SET status = ?, attempts = ?, last_error = NULL WHERE id = ?', 'delivered', attempt, id); return true; }
      error = `answered ${r.status}`;
    } catch (e) { error = String(e && e.message || e).slice(0, 200); }
    run('UPDATE webhook_deliveries SET status = ?, attempts = ?, last_error = ? WHERE id = ?', 'failed', attempt, error, id);
  }
  return false;
}

// Fire an event. Never blocks or fails the action that caused it.
function emit(event, data) {
  run('DELETE FROM webhook_deliveries WHERE at < ?', new Date(now() - 30 * 864e5).toISOString());
  const payload = { event, at: new Date(now()).toISOString(), data };
  for (const h of list()) {
    if (!h.active) continue;
    if (event !== 'test' && !h.events.includes('*') && !h.events.includes(event)) continue;
    background(deliver(h, event, payload));
  }
}

module.exports = { EVENTS, list, save, remove, deliveries, emit };
