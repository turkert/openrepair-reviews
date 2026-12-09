// Message templates (the review request and its reminders, by text and email) and reply templates
// (starting points for answering a review). Every template is editable by a manager.
//
// Google and the FTC rules, in two plain sentences: ask every customer the same way, never offer
// anything in return for a review, and never ask only happy customers or ask for a certain rating.
// The checks below refuse wording that offers a reward or asks for a star rating.
const { all, get, run } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const audit = require('./audit');

const KINDS = ['request_sms', 'request_email', 'reminder_sms', 'reminder_email', 'reply'];
const PLACEHOLDERS = ['first_name', 'shop_name', 'shop_phone', 'link', 'device', 'reviewer_name'];
const RULES = 'Ask every customer the same way and never offer anything in return for a review. Never ask only happy customers, and never ask for a certain star rating.';

const STARTERS = [
  { kind: 'request_sms', name: 'Review request (text)', body: 'Hi {first_name}, thanks for trusting {shop_name} with your repair. Would you share how it went? It takes a minute: {link}' },
  { kind: 'request_email', name: 'Review request (email)', subject: 'How did your repair go?', body: 'Hi {first_name},\n\nThanks for choosing {shop_name}. If you have a minute, we would love to hear how your repair went. Your review helps other people in town find an honest repair shop.\n\nLeave a review: {link}\n\nThank you,\n{shop_name}\n{shop_phone}' },
  { kind: 'reminder_sms', name: 'Reminder (text)', body: 'Hi {first_name}, {shop_name} here. If you have a minute, a quick review of your repair would mean a lot: {link}' },
  { kind: 'reminder_email', name: 'Reminder (email)', subject: 'A minute for {shop_name}?', body: 'Hi {first_name},\n\nJust a short reminder: if you have a minute, we would really value your review of your repair.\n\nLeave a review: {link}\n\nThank you,\n{shop_name}' },
  { kind: 'reply', name: 'Thank you (4 or 5 stars)', rating_min: 4, rating_max: 5, body: 'Thank you, {reviewer_name}! We are glad your repair went well and we appreciate you taking the time to say so. See you next time at {shop_name}.' },
  { kind: 'reply', name: 'Mixed (3 stars)', rating_min: 3, rating_max: 3, body: 'Thanks for the honest review, {reviewer_name}. We would like to hear what we could have done better. Please call us at {shop_phone} so we can make it right.' },
  { kind: 'reply', name: 'Unhappy (1 or 2 stars)', rating_min: 1, rating_max: 2, body: 'We are sorry to hear this, {reviewer_name}. This is not the experience we want for anyone at {shop_name}. Please call us at {shop_phone} and ask for the manager so we can look into it and fix it.' },
];

// Wording that offers a reward or asks for a rating. Refused in request and reminder templates.
const BANNED = [
  [/\b(discount|coupon|voucher|gift ?card|giveaway|raffle|prize|reward|cash ?back|free (case|screen protector|gift|item|repair))\b|\d+ ?% ?off|\$\d+ off/i, 'Do not offer anything in return for a review'],
  [/\b(5|five)[ -]?stars?\b|\bpositive review\b|\bgood review\b|\bgreat review\b/i, 'Do not ask for a certain star rating or a positive review'],
];

function check(kind, body, subject) {
  if (!KINDS.includes(kind)) throw new AppError(`Template kind must be one of ${KINDS.join(', ')}`);
  const text = `${subject || ''}\n${body || ''}`;
  if (!String(body || '').trim()) throw new AppError('The template text is empty');
  if (String(body).length > 2000) throw new AppError('The template text is too long (2000 characters at most)');
  const unknown = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((p) => !PLACEHOLDERS.includes(p));
  if (unknown.length) throw new AppError(`Unknown placeholder {${unknown[0]}}. Use ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')}`);
  if (kind !== 'reply') {
    if (!/\{link\}/.test(body)) throw new AppError('A request or reminder must contain {link}');
    for (const [re, msg] of BANNED) if (re.test(text)) throw new AppError(`${msg}. ${RULES}`);
  }
  if (/parts4cells/i.test(text)) throw new AppError('Supplier links are never sent to customers');
}

function seed() {
  if (get('SELECT COUNT(*) AS n FROM templates').n) return;
  const at = new Date(now()).toISOString();
  for (const t of STARTERS) run('INSERT INTO templates (kind, name, subject, body, rating_min, rating_max, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', t.kind, t.name, t.subject || null, t.body, t.rating_min ?? null, t.rating_max ?? null, at);
}

const list = () => ({ rules: RULES, placeholders: PLACEHOLDERS, templates: all('SELECT * FROM templates ORDER BY kind, id').map((t) => ({ ...t, active: !!t.active })) });
function getOne(id) { const t = get('SELECT * FROM templates WHERE id = ?', id); if (!t) throw new AppError('Template not found', 404); return { ...t, active: !!t.active }; }

// The active template of a kind (the newest active one wins).
const active = (kind) => get('SELECT * FROM templates WHERE kind = ? AND active = 1 ORDER BY id DESC LIMIT 1', kind);

function save(body, id, who) {
  const cur = id ? getOne(id) : null;
  const t = { kind: cur?.kind, name: cur?.name, subject: cur?.subject, body: cur?.body, rating_min: cur?.rating_min, rating_max: cur?.rating_max, active: cur ? cur.active : true, ...body };
  if (cur && body.kind && body.kind !== cur.kind) throw new AppError('A template cannot change its kind');
  check(t.kind, t.body, t.subject);
  if (!String(t.name || '').trim()) throw new AppError('Give the template a name');
  if (t.kind === 'reply') {
    const lo = Number(t.rating_min ?? 1); const hi = Number(t.rating_max ?? 5);
    if (!(lo >= 1 && hi <= 5 && lo <= hi)) throw new AppError('The star range must be from 1 to 5');
    t.rating_min = lo; t.rating_max = hi;
  } else { t.rating_min = null; t.rating_max = null; }
  const at = new Date(now()).toISOString();
  let newId = id;
  if (cur) run('UPDATE templates SET name = ?, subject = ?, body = ?, rating_min = ?, rating_max = ?, active = ?, updated_at = ? WHERE id = ?', String(t.name).trim().slice(0, 100), t.subject || null, String(t.body), t.rating_min, t.rating_max, !!t.active, at, id);
  else newId = run('INSERT INTO templates (kind, name, subject, body, rating_min, rating_max, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', t.kind, String(t.name).trim().slice(0, 100), t.subject || null, String(t.body), t.rating_min, t.rating_max, !!t.active, at).lastInsertRowid;
  audit.log(cur ? 'template.updated' : 'template.created', who, { template_id: newId, kind: t.kind });
  return getOne(newId);
}

function remove(id, who) {
  const t = getOne(id);
  if (t.kind !== 'reply' && get('SELECT COUNT(*) AS n FROM templates WHERE kind = ?', t.kind).n <= 1) throw new AppError('Keep at least one template of this kind. Edit it instead');
  run('DELETE FROM templates WHERE id = ?', id);
  audit.log('template.deleted', who, { template_id: id, kind: t.kind });
  return { ok: true };
}

// Fills placeholders. Unknown values become empty text; the result is plain text, never HTML.
function render(text, values) {
  return String(text || '').replace(/\{(\w+)\}/g, (_, k) => (values[k] === undefined || values[k] === null ? '' : String(values[k])))
    .replace(/[ \t]+([,.!?])/g, '$1').replace(/ {2,}/g, ' ');
}

module.exports = { KINDS, PLACEHOLDERS, RULES, STARTERS, seed, list, getOne, active, save, remove, render, check };
