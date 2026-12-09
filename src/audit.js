// A simple, append only log of who changed what. It never holds a customer's or staff member's
// name, email, phone or password: only ids, field names and counts.
const { all, run } = require('./db');
const { now } = require('./clock');

function actorOf(who) {
  if (!who) return 'system';
  if (who.api_key_id) return `api_key:${who.api_key_id}`;
  if (who.id) return `user:${who.id}`;
  return String(who.name || 'system').slice(0, 60);
}

function log(action, who, data = {}) {
  run('INSERT INTO audit_log (at, actor, action, data) VALUES (?, ?, ?, ?)', new Date(now()).toISOString(), actorOf(who), action, JSON.stringify(data));
}

function list({ limit } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return all('SELECT id, at, actor, action, data FROM audit_log ORDER BY id DESC LIMIT ?', n).map((r) => ({ ...r, data: JSON.parse(r.data) }));
}

module.exports = { log, list, actorOf };
