// Database layer. The app talks to SQLite through a small driver so the same code runs:
//   on Node.js (self hosting)            src/drivers/node.js     (node:sqlite)
//   on Cloudflare (one click deploy)     src/drivers/durable.js  (Durable Object SQLite)
// A driver provides: all(sql, params), get(sql, params), run(sql, params) returning
// { lastInsertRowid, changes }, exec(sql) for multi statement scripts, and transaction(fn).
let driver = null;
function setDriver(d) { driver = d; }
function need() { if (!driver) throw new Error('Database driver not set'); return driver; }

// SQLite cannot bind undefined or booleans; normalise once here for every driver.
const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
const all = (sql, ...p) => need().all(sql, norm(p));
const get = (sql, ...p) => need().get(sql, norm(p));
const run = (sql, ...p) => need().run(sql, norm(p));
const tx = (fn) => need().transaction(fn);

// Each migration runs once, in order. Add new ones at the end; never edit old ones.
// There is no supplier table and no supplier setting, on purpose (see src/supplier.js).
const MIGRATIONS = [
  // 1: settings, private key values, staff accounts, API keys, rate limits and the audit log.
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'tech' CHECK (role IN ('admin', 'manager', 'tech')),
    active INTEGER NOT NULL DEFAULT 1, session_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    read_only INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_used_at TEXT, revoked_at TEXT);
  CREATE TABLE rate_hits (
    bucket TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket, window_start));
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
  CREATE INDEX audit_log_at ON audit_log (at);
  `,
  // 2: customers, review requests, messages, the suppression list, templates, counter cards,
  // clicks, reviews pasted for reply drafting, rating snapshots and outbound webhooks.
  `
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, email TEXT COLLATE NOCASE,
    consent_sms INTEGER NOT NULL DEFAULT 0, consent_email INTEGER NOT NULL DEFAULT 0,
    consent_source TEXT, consent_at TEXT, opted_out_at TEXT, source TEXT NOT NULL DEFAULT 'manual',
    external_ref TEXT, created_at TEXT NOT NULL);
  CREATE INDEX customers_phone ON customers (phone);
  CREATE INDEX customers_email ON customers (email);
  CREATE INDEX customers_ref ON customers (source, external_ref);
  CREATE TABLE requests (
    id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), token TEXT UNIQUE NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'csv', 'api', 'hook', 'pos')),
    ticket_ref TEXT, device TEXT, staff TEXT,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'ready', 'sent', 'clicked', 'done', 'stopped', 'failed')),
    step INTEGER NOT NULL DEFAULT 0, next_send_at TEXT, sent_at TEXT, clicked_at TEXT,
    stopped_reason TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX requests_status ON requests (status, next_send_at);
  CREATE INDEX requests_customer ON requests (customer_id, created_at);
  CREATE INDEX requests_created ON requests (created_at);
  CREATE INDEX requests_ticket ON requests (source, ticket_ref);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES requests(id), step INTEGER NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
    provider TEXT NOT NULL CHECK (provider IN ('twilio', 'resend', 'webhook', 'device')),
    recipient TEXT NOT NULL, subject TEXT, body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'opened_on_device')),
    provider_ref TEXT, error TEXT, at TEXT NOT NULL);
  CREATE INDEX messages_request ON messages (request_id, id);
  CREATE TABLE suppressions (
    id INTEGER PRIMARY KEY, phone TEXT, email TEXT COLLATE NOCASE, reason TEXT NOT NULL, at TEXT NOT NULL);
  CREATE INDEX suppressions_phone ON suppressions (phone);
  CREATE INDEX suppressions_email ON suppressions (email);
  CREATE TABLE templates (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('request_sms', 'request_email', 'reminder_sms', 'reminder_email', 'reply')),
    name TEXT NOT NULL, subject TEXT, body TEXT NOT NULL, rating_min INTEGER, rating_max INTEGER,
    active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
  CREATE TABLE cards (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, headline TEXT NOT NULL, subline TEXT NOT NULL DEFAULT '',
    layout TEXT NOT NULL DEFAULT 'tent' CHECK (layout IN ('tent', 'sticker', 'receipt')),
    code TEXT UNIQUE NOT NULL, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE clicks (
    id INTEGER PRIMARY KEY, request_id INTEGER REFERENCES requests(id), card_id INTEGER REFERENCES cards(id),
    target TEXT NOT NULL DEFAULT 'google', at TEXT NOT NULL);
  CREATE INDEX clicks_at ON clicks (at);
  CREATE INDEX clicks_card ON clicks (card_id, at);
  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL DEFAULT 'google', rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    author_name TEXT, body TEXT NOT NULL DEFAULT '', review_time TEXT, reply_text TEXT,
    reply_status TEXT NOT NULL DEFAULT 'none' CHECK (reply_status IN ('none', 'drafted', 'posted')),
    created_by TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE rating_snapshots (
    day TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'google', rating REAL NOT NULL, review_count INTEGER NOT NULL,
    PRIMARY KEY (day, source));
  CREATE TABLE webhooks (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, events TEXT NOT NULL DEFAULT '["*"]', active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL);
  CREATE TABLE webhook_deliveries (
    id INTEGER PRIMARY KEY, webhook_id INTEGER NOT NULL REFERENCES webhooks(id), event TEXT NOT NULL,
    status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, at TEXT NOT NULL);
  CREATE INDEX webhook_deliveries_at ON webhook_deliveries (at);
  `,
];

function migrate() {
  need().exec('CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)');
  const done = new Set(all('SELECT id FROM _migrations').map((r) => r.id));
  MIGRATIONS.forEach((sql, i) => {
    const id = i + 1;
    if (done.has(id)) return;
    tx(() => { need().exec(sql); run('INSERT INTO _migrations (id) VALUES (?)', id); });
  });
}

const kvGet = (key) => get('SELECT value FROM kv WHERE key = ?', key)?.value ?? null;
const kvSet = (key, value) => run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
const schemaVersion = () => get('SELECT MAX(id) AS v FROM _migrations')?.v || 0;

module.exports = { setDriver, migrate, all, get, run, tx, kvGet, kvSet, schemaVersion, MIGRATIONS };
