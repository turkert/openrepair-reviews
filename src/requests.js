// Customers, review requests, the suppression list and sending.
//
// Flow: a request is created (by staff, CSV, the API, a hook or OpenRepairPOS), checked, timed,
// and then sent automatically through the shop's own provider, or put on the Ready to send list
// where one tap opens the shop's own phone or mail app with the message filled in.
//
// Every customer gets the same Google review link. There is no rating question before the link
// and no code path that could add one (test/requests.test.js checks the public pages for it).
const { all, get, run, tx } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const random = require('./random');
const S = require('./settings');
const T = require('./templates');
const P = require('./providers');
const hooks = require('./webhooks');
const audit = require('./audit');

const iso = (t) => new Date(t).toISOString();
const STATUSES = ['waiting', 'ready', 'sent', 'clicked', 'done', 'stopped', 'failed'];
const OPEN = ['waiting', 'ready', 'sent', 'failed']; // a request that may still send a message

// ---------- contact details

// Keeps digits and a leading +. Ten digit numbers are taken as US or Canada numbers.
function normPhone(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) throw new AppError('That phone number does not look right');
  if (s.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}
function normEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || s.length > 200) throw new AppError('That email address does not look right');
  return s;
}
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

// ---------- suppression list (never contacted again; survives customer deletion)

function isSuppressed(phone, email) {
  return !!((phone && get('SELECT 1 FROM suppressions WHERE phone = ?', phone)) || (email && get('SELECT 1 FROM suppressions WHERE email = ?', email)));
}
function suppress({ phone, email }, reason, who) {
  const p = phone ? normPhone(phone) : null; const e = email ? normEmail(email) : null;
  if (!p && !e) throw new AppError('Give a phone number or an email address');
  const at = iso(now());
  tx(() => {
    if (p && !get('SELECT 1 FROM suppressions WHERE phone = ?', p)) run('INSERT INTO suppressions (phone, reason, at) VALUES (?, ?, ?)', p, reason, at);
    if (e && !get('SELECT 1 FROM suppressions WHERE email = ?', e)) run('INSERT INTO suppressions (email, reason, at) VALUES (?, ?, ?)', e, reason, at);
    const ids = all('SELECT id FROM customers WHERE (phone IS NOT NULL AND phone = ?) OR (email IS NOT NULL AND email = ?)', p, e).map((r) => r.id);
    for (const id of ids) {
      run('UPDATE customers SET opted_out_at = COALESCE(opted_out_at, ?) WHERE id = ?', at, id);
      stopOpen(id, 'opted_out');
    }
    audit.log('customer.opted_out', who, { reason, customers: ids.length });
    for (const id of ids) hooks.emit('customer.opted_out', { customer_id: id, reason });
  });
  return { ok: true };
}
const listSuppressions = () => all('SELECT id, phone, email, reason, at FROM suppressions ORDER BY id DESC');
function unsuppress(id, who) {
  const r = get('SELECT * FROM suppressions WHERE id = ?', id);
  if (!r) throw new AppError('Not found', 404);
  tx(() => {
    run('DELETE FROM suppressions WHERE id = ?', id);
    run('UPDATE customers SET opted_out_at = NULL WHERE (phone IS NOT NULL AND phone = ?) OR (email IS NOT NULL AND email = ?)', r.phone, r.email);
    audit.log('suppression.removed', who, { suppression_id: id });
  });
  return { ok: true };
}

// ---------- customers

function upsertCustomer(input, source) {
  const name = String(input.name || '').trim().slice(0, 100);
  if (!name) throw new AppError('Customer name is required');
  const phone = normPhone(input.phone); const email = normEmail(input.email);
  const ref = input.external_ref ? String(input.external_ref).slice(0, 100) : null;
  let c = (ref && get('SELECT * FROM customers WHERE source = ? AND external_ref = ?', source, ref))
    || (phone && get('SELECT * FROM customers WHERE phone = ? ORDER BY id LIMIT 1', phone))
    || (email && get('SELECT * FROM customers WHERE email = ? ORDER BY id LIMIT 1', email));
  const at = iso(now());
  const consentSource = input.consent_source ? String(input.consent_source).slice(0, 100) : source;
  if (!c) {
    const id = run(`INSERT INTO customers (name, phone, email, consent_sms, consent_email, consent_source, consent_at, source, external_ref, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, name, phone, email, !!input.consent_sms, !!input.consent_email,
    input.consent_sms || input.consent_email ? consentSource : null, input.consent_sms || input.consent_email ? at : null, source, ref, at).lastInsertRowid;
    return get('SELECT * FROM customers WHERE id = ?', id);
  }
  // Fill in what was missing; record new consent. Consent is never taken away here (opt-out does that).
  const gave = (input.consent_sms && !c.consent_sms) || (input.consent_email && !c.consent_email);
  run(`UPDATE customers SET name = ?, phone = COALESCE(?, phone), email = COALESCE(?, email),
    consent_sms = MAX(consent_sms, ?), consent_email = MAX(consent_email, ?),
    consent_source = CASE WHEN ? THEN ? ELSE consent_source END, consent_at = CASE WHEN ? THEN ? ELSE consent_at END
    WHERE id = ?`, name, phone, email, !!input.consent_sms, !!input.consent_email, gave, consentSource, gave, at, c.id);
  c = get('SELECT * FROM customers WHERE id = ?', c.id);
  return c;
}

const publicCustomer = (c) => c && ({ ...c, consent_sms: !!c.consent_sms, consent_email: !!c.consent_email, suppressed: isSuppressed(c.phone, c.email) });

function listCustomers({ q, limit } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const term = String(q || '').trim();
  const rows = term
    ? all(`SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT ?`, `%${term}%`, `%${term.replace(/\D/g, '') || term}%`, `%${term}%`, n)
    : all('SELECT * FROM customers ORDER BY id DESC LIMIT ?', n);
  return rows.map(publicCustomer);
}
function getCustomer(id) {
  const c = get('SELECT * FROM customers WHERE id = ?', id);
  if (!c) throw new AppError('Customer not found', 404);
  return { ...publicCustomer(c), requests: all('SELECT id, status, created_at, ticket_ref, device FROM requests WHERE customer_id = ? ORDER BY id DESC', id) };
}
function updateCustomer(id, body, who) {
  const c = get('SELECT * FROM customers WHERE id = ?', id);
  if (!c) throw new AppError('Customer not found', 404);
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 100) : c.name;
  if (!name) throw new AppError('Customer name is required');
  const phone = body.phone !== undefined ? normPhone(body.phone) : c.phone;
  const email = body.email !== undefined ? normEmail(body.email) : c.email;
  const sms = body.consent_sms !== undefined ? !!body.consent_sms : !!c.consent_sms;
  const em = body.consent_email !== undefined ? !!body.consent_email : !!c.consent_email;
  const changed = sms !== !!c.consent_sms || em !== !!c.consent_email;
  run('UPDATE customers SET name = ?, phone = ?, email = ?, consent_sms = ?, consent_email = ?, consent_source = CASE WHEN ? THEN ? ELSE consent_source END, consent_at = CASE WHEN ? THEN ? ELSE consent_at END WHERE id = ?',
    name, phone, email, sms, em, changed, body.consent_source ? String(body.consent_source).slice(0, 100) : 'staff', changed, iso(now()), id);
  audit.log('customer.updated', who, { customer_id: id, fields: Object.keys(body) });
  return getCustomer(id);
}
// Removes a customer's personal data. The suppression list keeps opted out contacts on purpose.
function deleteCustomer(id, who) {
  if (!get('SELECT 1 FROM customers WHERE id = ?', id)) throw new AppError('Customer not found', 404);
  tx(() => {
    const reqs = all('SELECT id FROM requests WHERE customer_id = ?', id).map((r) => r.id);
    for (const r of reqs) { run('DELETE FROM messages WHERE request_id = ?', r); run('UPDATE clicks SET request_id = NULL WHERE request_id = ?', r); }
    run('DELETE FROM requests WHERE customer_id = ?', id);
    run('DELETE FROM customers WHERE id = ?', id);
    audit.log('customer.deleted', who, { customer_id: id, requests: reqs.length });
  });
  return { ok: true };
}

// ---------- timing

// Hour and minute in the shop's time zone, as "HH:MM".
function localTime(t, tz) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t));
  const h = parts.find((p) => p.type === 'hour').value; const m = parts.find((p) => p.type === 'minute').value;
  return `${h}:${m}`;
}
// The first moment at or after t that falls inside the shop's sending hours.
function inSendingHours(t, s = S.getSettings()) {
  const step = 15 * 60e3;
  let x = t;
  for (let i = 0; i < 4 * 48; i++, x = Math.ceil((x + 1) / step) * step) {
    const lt = localTime(x, s.timezone);
    if (lt >= s.quiet_start && lt < s.quiet_end) return x;
  }
  return t;
}

// ---------- requests

function rowOut(r) {
  if (!r) return r;
  const c = get('SELECT id, name, phone, email, consent_sms, consent_email, opted_out_at FROM customers WHERE id = ?', r.customer_id);
  return { ...r, customer: c ? { ...c, consent_sms: !!c.consent_sms, consent_email: !!c.consent_email } : null };
}
function getRequest(id, origin) {
  const r = get('SELECT * FROM requests WHERE id = ?', id);
  if (!r) throw new AppError('Request not found', 404);
  const out = rowOut(r);
  out.messages = all('SELECT id, step, channel, provider, recipient, subject, body, status, error, at FROM messages WHERE request_id = ? ORDER BY id', id);
  out.clicks = get('SELECT COUNT(*) AS n FROM clicks WHERE request_id = ?', id).n;
  out.link = `${baseUrl(origin)}/r/${r.token}`;
  if (['ready', 'waiting', 'failed', 'sent'].includes(r.status) && out.customer) out.compose = compose(r, out.customer, origin);
  return out;
}

function listRequests({ status, q, limit, before } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const where = []; const params = [];
  if (status) {
    const list = String(status).split(',').filter((s) => STATUSES.includes(s));
    if (list.length) { where.push(`r.status IN (${list.map(() => '?').join(',')})`); params.push(...list); }
  }
  if (before) { where.push('r.id < ?'); params.push(Number(before)); }
  if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR r.ticket_ref LIKE ? OR r.device LIKE ?)'); const t = `%${String(q).trim()}%`; params.push(t, t, t, t, t); }
  const rows = all(`SELECT r.*, c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email FROM requests r JOIN customers c ON c.id = r.customer_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.id DESC LIMIT ?`, ...params, n);
  return rows;
}

function stopOpen(customerId, reason) {
  const at = iso(now());
  const open = all(`SELECT id FROM requests WHERE customer_id = ? AND status IN (${OPEN.map(() => '?').join(',')})`, customerId, ...OPEN);
  for (const r of open) {
    run("UPDATE requests SET status = 'stopped', stopped_reason = ?, next_send_at = NULL, updated_at = ? WHERE id = ?", reason, at, r.id);
    hooks.emit('request.stopped', { request_id: r.id, reason });
  }
}

// Checks, in this order: suppression list, opt-out, cooldown, a phone or email exists.
// Returns the reason a request may not go out, or null. Consent is checked per channel at send time.
function blockReason(c, excludeId = null) {
  const s = S.getSettings();
  if (isSuppressed(c.phone, c.email)) return 'opted_out';
  if (c.opted_out_at) return 'opted_out';
  if (s.cooldown_days > 0) {
    const since = iso(now() - s.cooldown_days * 864e5);
    const recent = get("SELECT 1 FROM requests WHERE customer_id = ? AND id IS NOT ? AND created_at >= ? AND step > 0 AND status <> 'stopped' LIMIT 1", c.id, excludeId, since);
    if (recent) return 'cooldown';
  }
  if (!c.phone && !c.email) return 'no_contact';
  return null;
}

const SOURCES = ['manual', 'csv', 'api', 'hook', 'pos'];

// input: name, phone, email, consent_sms, consent_email, consent_source, ticket_ref, device, staff,
// external_ref, send_now (staff at the counter: skip the delay and the sending hours).
function createRequest(input, source, who, origin) {
  if (!SOURCES.includes(source)) throw new AppError('Unknown source');
  const s = S.getSettings();
  const out = tx(() => {
    const ticket = input.ticket_ref ? String(input.ticket_ref).trim().slice(0, 60) : null;
    if (ticket && ['pos', 'hook', 'api', 'csv'].includes(source)) {
      const dupe = get('SELECT id FROM requests WHERE source = ? AND ticket_ref = ?', source, ticket);
      if (dupe) return { duplicate: true, id: dupe.id };
    }
    const c = upsertCustomer(input, source);
    const at = now();
    const reason = blockReason(c);
    const status = reason ? 'stopped' : 'waiting';
    let next = null;
    if (!reason) next = input.send_now ? at : inSendingHours(at + s.send_delay_hours * 3600e3, s);
    const id = run(`INSERT INTO requests (customer_id, token, source, ticket_ref, device, staff, status, next_send_at, stopped_reason, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, c.id, random.bytes(9).toString('base64url'), source, ticket,
    input.device ? String(input.device).trim().slice(0, 100) : null, input.staff ? String(input.staff).trim().slice(0, 60) : (who?.name || null),
    status, next ? iso(next) : null, reason, audit.actorOf(who), iso(at), iso(at)).lastInsertRowid;
    audit.log('request.created', who, { request_id: id, source, status });
    hooks.emit('request.created', { request_id: id, source, status, stopped_reason: reason, ticket_ref: ticket });
    if (reason) hooks.emit('request.stopped', { request_id: id, reason });
    return { id };
  });
  if (out.duplicate) return { ...getRequest(out.id, origin), duplicate: true };
  return getRequest(out.id, origin);
}

// ---------- messages

function baseUrl(origin) { return (S.setting('base_url') || origin || '').replace(/\/+$/, ''); }

// The message for the next step of a request, on each channel the customer can get.
function compose(r, c, origin) {
  const s = S.getSettings();
  const reminder = r.step > 0;
  const base = baseUrl(origin);
  const values = { first_name: firstName(c.name), shop_name: s.shop_name || 'our shop', shop_phone: s.shop_phone, link: `${base}/r/${r.token}`, device: r.device || 'device' };
  const out = {};
  const sms = T.active(reminder ? 'reminder_sms' : 'request_sms');
  const em = T.active(reminder ? 'reminder_email' : 'request_email');
  if (c.phone && sms) out.sms = { to: c.phone, body: T.render(sms.body, values) };
  if (c.email && em) out.email = { to: c.email, subject: T.render(em.subject || 'How did your repair go?', values), body: T.render(em.body, values), unsubscribe_url: `${base}/u/${r.token}` };
  return out;
}

// Plan the next step after a message went out: a reminder, or nothing.
function afterSend(r, at) {
  const s = S.getSettings();
  const step = r.step + 1;
  const next = step <= s.reminder_count ? iso(inSendingHours(at + s.reminder_delay_days * 864e5, s)) : null;
  run("UPDATE requests SET status = 'sent', step = ?, sent_at = COALESCE(sent_at, ?), next_send_at = ?, updated_at = ? WHERE id = ?", step, iso(at), next, iso(at), r.id);
  hooks.emit('request.sent', { request_id: r.id, step });
}

// Which channel and provider would send this request automatically, or null for Ready to send.
function autoRoute(r, c) {
  const s = S.getSettings();
  const order = s.channel_order === 'email_first' ? ['email', 'sms'] : ['sms', 'email'];
  for (const ch of order) {
    const has = ch === 'sms' ? c.phone && c.consent_sms : c.email && c.consent_email;
    const provider = P.providerFor(ch);
    if (has && provider) return { channel: ch, provider };
  }
  return null;
}

async function sendOne(r, origin) {
  const c = get('SELECT * FROM customers WHERE id = ?', r.customer_id);
  const reason = c ? (isSuppressed(c.phone, c.email) || c.opted_out_at ? 'opted_out' : null) : 'no_contact';
  if (reason) { run("UPDATE requests SET status = 'stopped', stopped_reason = ?, next_send_at = NULL, updated_at = ? WHERE id = ?", reason, iso(now()), r.id); return 'stopped'; }
  const route = autoRoute(r, c);
  if (!route) {
    run("UPDATE requests SET status = 'ready', next_send_at = NULL, updated_at = ? WHERE id = ?", iso(now()), r.id);
    return 'ready';
  }
  const msg = compose(r, c, origin)[route.channel];
  if (!msg) { run("UPDATE requests SET status = 'ready', next_send_at = NULL, updated_at = ? WHERE id = ?", iso(now()), r.id); return 'ready'; }
  // Claim the request first, so a second run cannot send the same step twice.
  const claim = run("UPDATE requests SET next_send_at = NULL, updated_at = ? WHERE id = ? AND step = ? AND next_send_at IS NOT NULL", iso(now()), r.id, r.step);
  if (!claim.changes) return 'skipped';
  try {
    const res = await P.send(route.provider, { channel: route.channel, request_id: r.id, ...msg });
    const at = now();
    tx(() => {
      run(`INSERT INTO messages (request_id, step, channel, provider, recipient, subject, body, status, provider_ref, at) VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)`,
        r.id, r.step, route.channel, route.provider, msg.to, msg.subject || null, res.body, res.ref, iso(at));
      afterSend(r, at);
    });
    return 'sent';
  } catch (e) {
    const err = String(e && e.message || e).slice(0, 300);
    tx(() => {
      run(`INSERT INTO messages (request_id, step, channel, provider, recipient, subject, body, status, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, 'failed', ?, ?)`,
        r.id, r.step, route.channel, route.provider, msg.to, msg.subject || null, msg.body, err, iso(now()));
      run("UPDATE requests SET status = 'failed', stopped_reason = ?, updated_at = ? WHERE id = ?", err, iso(now()), r.id);
    });
    return 'failed';
  }
}

// Sends everything that is due. Called by the Durable Object alarm (Cloudflare), a timer (Node.js)
// and right after a request is created. Returns counts.
async function processDue(origin) {
  const due = all(`SELECT * FROM requests WHERE status IN ('waiting', 'sent') AND next_send_at IS NOT NULL AND next_send_at <= ? ORDER BY next_send_at LIMIT 50`, iso(now()));
  const counts = { sent: 0, ready: 0, failed: 0, stopped: 0, skipped: 0 };
  for (const r of due) counts[await sendOne(r, origin)]++;
  return counts;
}
// The time of the next due send, for the alarm. Null when nothing is waiting.
const nextDue = () => get("SELECT MIN(next_send_at) AS t FROM requests WHERE status IN ('waiting', 'sent') AND next_send_at IS NOT NULL")?.t || null;

// Staff sent the message from their own phone or mail app (the Ready to send list).
function markSentOnDevice(id, body, who, origin) {
  const r = get('SELECT * FROM requests WHERE id = ?', id);
  if (!r) throw new AppError('Request not found', 404);
  if (!['ready', 'waiting', 'failed', 'sent'].includes(r.status)) throw new AppError(`This request is ${r.status}`);
  const c = get('SELECT * FROM customers WHERE id = ?', r.customer_id);
  const reason = blockReason(c, r.id);
  if (reason === 'opted_out') throw new AppError('This customer opted out. Do not contact them again');
  const channel = ['sms', 'email', 'whatsapp'].includes(body.channel) ? body.channel : null;
  if (!channel) throw new AppError('channel must be sms, email or whatsapp');
  const m = compose(r, c, origin)[channel === 'whatsapp' ? 'sms' : channel];
  if (!m) throw new AppError(`This customer has no ${channel === 'email' ? 'email address' : 'phone number'}`);
  const at = now();
  tx(() => {
    run(`INSERT INTO messages (request_id, step, channel, provider, recipient, subject, body, status, at) VALUES (?, ?, ?, 'device', ?, ?, ?, 'opened_on_device', ?)`,
      r.id, r.step, channel, m.to, m.subject || null, m.body, iso(at));
    afterSend(r, at);
    // A reminder sent by hand comes back to the Ready to send list when it is due.
    audit.log('request.sent_on_device', who, { request_id: r.id, channel, step: r.step });
  });
  return getRequest(id, origin);
}

function setStatus(id, action, who, origin) {
  const r = get('SELECT * FROM requests WHERE id = ?', id);
  if (!r) throw new AppError('Request not found', 404);
  const at = iso(now());
  if (action === 'done') {
    run("UPDATE requests SET status = 'done', next_send_at = NULL, updated_at = ? WHERE id = ?", at, id);
  } else if (action === 'stop') {
    if (!OPEN.includes(r.status)) throw new AppError(`This request is already ${r.status}`);
    run("UPDATE requests SET status = 'stopped', stopped_reason = 'staff', next_send_at = NULL, updated_at = ? WHERE id = ?", at, id);
    hooks.emit('request.stopped', { request_id: id, reason: 'staff' });
  } else if (action === 'retry') {
    if (!['failed', 'ready', 'stopped'].includes(r.status)) throw new AppError(`A ${r.status} request cannot be retried`);
    const c = get('SELECT * FROM customers WHERE id = ?', r.customer_id);
    const reason = blockReason(c, r.id);
    if (reason) throw new AppError(reason === 'cooldown' ? 'This customer was asked recently (cooldown)' : reason === 'opted_out' ? 'This customer opted out' : 'This customer has no phone or email');
    run("UPDATE requests SET status = ?, stopped_reason = NULL, next_send_at = ?, updated_at = ? WHERE id = ?", r.step ? 'sent' : 'waiting', at, at, id);
  } else throw new AppError('Unknown action');
  audit.log(`request.${action}`, who, { request_id: id });
  return getRequest(id, origin);
}

// ---------- the public short link

const BOT = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram|skype|linkedin|embedly|quora|pinterest|vkshare|w3c_validator|curl|wget|python-requests|headless/i;
const isBot = (ua) => !ua || BOT.test(ua);

// A customer opened their link: count it once per request (link previews are not counted) and
// return where to send them. Every customer goes to the same Google review link.
function clickRequest(token, ua) {
  const r = get('SELECT * FROM requests WHERE token = ?', String(token));
  if (!r) return null;
  const s = S.getSettings();
  if (!isBot(ua)) {
    const at = iso(now());
    tx(() => {
      run('INSERT INTO clicks (request_id, target, at) VALUES (?, ?, ?)', r.id, 'google', at);
      if (!r.clicked_at) {
        const stop = s.stop_on_click && ['waiting', 'ready', 'sent', 'failed'].includes(r.status);
        run(`UPDATE requests SET clicked_at = ?, status = CASE WHEN ? THEN 'clicked' ELSE status END, next_send_at = CASE WHEN ? THEN NULL ELSE next_send_at END, updated_at = ? WHERE id = ?`, at, stop, stop, at, r.id);
        hooks.emit('request.clicked', { request_id: r.id });
      }
    });
  }
  return { url: s.review_url || null, shop_name: s.shop_name };
}

function optOutByToken(token) {
  const r = get('SELECT * FROM requests WHERE token = ?', String(token));
  if (!r) return null;
  const c = get('SELECT * FROM customers WHERE id = ?', r.customer_id);
  if (c && (c.phone || c.email)) suppress({ phone: c.phone, email: c.email }, 'customer_link', { name: 'customer' });
  return { shop_name: S.setting('shop_name') };
}

// ---------- device links (built for the staff app; the browser picks the right sms: form)

function deviceLinks(id, origin) {
  const r = getRequest(id, origin);
  const m = r.compose || {};
  const out = {};
  if (m.sms) {
    const num = m.sms.to; const body = encodeURIComponent(m.sms.body);
    out.sms_ios = `sms:${num}&body=${body}`;
    out.sms_android = `sms:${num}?body=${body}`;
    out.whatsapp = `https://wa.me/${num.replace(/\D/g, '')}?text=${body}`;
  }
  if (m.email) out.email = `mailto:${encodeURIComponent(m.email.to)}?subject=${encodeURIComponent(m.email.subject)}&body=${encodeURIComponent(`${m.email.body}\n\nTo stop these emails: ${m.email.unsubscribe_url}`)}`;
  return out;
}

module.exports = {
  STATUSES, SOURCES, normPhone, normEmail, firstName, isSuppressed, suppress, listSuppressions, unsuppress,
  upsertCustomer, listCustomers, getCustomer, updateCustomer, deleteCustomer, localTime, inSendingHours,
  createRequest, getRequest, listRequests, compose, processDue, nextDue, markSentOnDevice, setStatus,
  clickRequest, optOutByToken, deviceLinks, isBot, baseUrl,
};
