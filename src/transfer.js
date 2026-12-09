// CSV import of customers, and full export and import of the shop's data, so a shop can move or
// leave at any time. Exports never contain passwords, API keys, sessions or secrets.
const { all, get, run, tx, schemaVersion } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const CSV = require('./csv');
const R = require('./requests');
const audit = require('./audit');
const { VERSION } = require('./version');

const TABLES = ['customers', 'requests', 'messages', 'suppressions', 'templates', 'cards', 'clicks', 'reviews', 'rating_snapshots', 'webhooks', 'settings'];
const HEADERS = {
  name: ['name', 'customer', 'customer name', 'full name'],
  phone: ['phone', 'mobile', 'cell', 'phone number', 'telephone'],
  email: ['email', 'e-mail', 'email address'],
  ticket_ref: ['ticket', 'ticket number', 'ticket_ref', 'invoice', 'order'],
  device: ['device', 'model', 'device model'],
  staff: ['staff', 'technician', 'tech'],
};

// body: { csv, consent_sms, consent_email, consent_source, create_requests }
function importCsv(body, who, origin) {
  const rows = CSV.parse(body.csv);
  if (rows.length < 2) throw new AppError('The CSV needs a header row and at least one customer');
  if (rows.length > 2001) throw new AppError('Import at most 2000 customers at a time');
  const head = rows[0].map((h) => String(h).trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
  if (col.name < 0) throw new AppError('The CSV needs a name column');
  if (col.phone < 0 && col.email < 0) throw new AppError('The CSV needs a phone or an email column');
  const result = { customers: 0, requests: 0, stopped: 0, skipped: [] };
  rows.slice(1).forEach((r, i) => {
    const v = (k) => (col[k] >= 0 ? String(r[col[k]] || '').trim() : '');
    const input = { name: v('name'), phone: v('phone'), email: v('email'), ticket_ref: v('ticket_ref') || null, device: v('device') || null, staff: v('staff') || null, consent_sms: !!body.consent_sms, consent_email: !!body.consent_email, consent_source: body.consent_source || 'csv import' };
    if (!input.phone && !input.email) { result.skipped.push({ row: i + 2, error: 'no phone or email' }); return; }
    try {
      if (body.create_requests === false) { tx(() => R.upsertCustomer(input, 'csv')); result.customers++; return; }
      const out = R.createRequest(input, 'csv', who, origin);
      result.customers++;
      if (!out.duplicate) result.requests++;
      if (out.status === 'stopped') result.stopped++;
    } catch (e) { result.skipped.push({ row: i + 2, error: e.message }); }
  });
  audit.log('import.csv', who, { rows: rows.length - 1, requests: result.requests, skipped: result.skipped.length });
  return result;
}

function exportAll(who) {
  const data = {};
  for (const t of TABLES) data[t] = all(`SELECT * FROM ${t}`);
  audit.log('export.json', who, {});
  return { app: 'openrepair-reviews', version: VERSION, schema: schemaVersion(), exported_at: new Date(now()).toISOString(), data };
}
function exportCsv(table, who) {
  if (!TABLES.includes(table)) throw new AppError(`Unknown table. Use ${TABLES.join(', ')}`, 404);
  audit.log('export.csv', who, { table });
  return CSV.write(all(`SELECT * FROM ${table}`));
}

// Imports an export into a fresh shop (no customers or requests yet). Settings and templates
// replace the starter ones.
function importAll(body, who) {
  if (!body || body.app !== 'openrepair-reviews' || !body.data) throw new AppError('This is not an OpenRepair Reviews export');
  if (get('SELECT COUNT(*) AS n FROM customers').n || get('SELECT COUNT(*) AS n FROM requests').n) throw new AppError('Import only works on a fresh shop with no customers yet');
  const counts = {};
  tx(() => {
    run('DELETE FROM templates');
    for (const t of TABLES) {
      const rows = Array.isArray(body.data[t]) ? body.data[t] : [];
      const cols = new Set(all(`PRAGMA table_info(${t})`).map((c) => c.name));
      for (const r of rows) {
        const keys = Object.keys(r).filter((k) => cols.has(k));
        if (t === 'settings' && /supplier|parts|p4c/i.test(String(r.key))) continue;
        if (t === 'settings' && String(r.key).startsWith('limit.')) continue;
        run(`INSERT OR REPLACE INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => r[k]));
      }
      counts[t] = rows.length;
    }
    audit.log('import.json', who, counts);
  });
  return { ok: true, counts };
}

module.exports = { TABLES, importCsv, exportAll, exportCsv, importAll };
