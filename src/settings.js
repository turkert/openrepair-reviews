// Shop settings. Every setting is editable by a manager. There is no supplier setting: a write
// with a supplier-like key is refused (see test/supplier.test.js).
const { all, run, tx } = require('./db');
const { AppError } = require('./errors');
const audit = require('./audit');

const DEFAULTS = Object.freeze({
  shop_name: '',
  shop_phone: '',
  timezone: 'America/Chicago',
  base_url: '', // the address of this app, used in links inside messages (set from the first visit)
  review_url: '', // the Google review link the owner copies from Google
  send_delay_hours: 2, // wait this long after a repair before the first message
  quiet_start: '09:00', // automatic messages only go out between these times, shop time
  quiet_end: '20:00',
  cooldown_days: 90, // never ask the same customer again within this many days
  reminder_count: 1, // reminders after the first message (0, 1 or 2)
  reminder_delay_days: 3,
  stop_on_click: true, // no reminder once the customer opened the review link
  channel_order: 'sms_first', // or email_first
  pos_statuses: ['Completed'], // OpenRepairPOS ticket statuses that start a review request
  pos_consent: false, // the shop's intake form covers review messages, so POS customers count as consented
});

const GOOGLE_HOSTS = ['g.page', 'search.google.com', 'www.google.com', 'google.com', 'maps.app.goo.gl', 'goo.gl', 'maps.google.com', 'business.google.com'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const BLOCKED_KEY = /supplier|parts|p4c|vendor|store_url|catalog/i;

function validTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0); return true; } catch { return false; }
}

// Accepts the link the owner copies from Google, or a link built from a Place ID.
function checkReviewUrl(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  let u;
  try { u = new URL(v); } catch { throw new AppError('The review link must be a full web address that starts with https://'); }
  if (u.protocol !== 'https:') throw new AppError('The review link must start with https://');
  if (!GOOGLE_HOSTS.includes(u.hostname.toLowerCase())) throw new AppError('Paste the review link you copied from your Google Business Profile (it usually starts with https://g.page/r/)');
  return u.toString();
}
const placeIdUrl = (placeId) => {
  const id = String(placeId || '').trim();
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new AppError('That does not look like a Google Place ID');
  return `https://search.google.com/local/writereview?placeid=${id}`;
};

function getSettings() {
  const out = { ...DEFAULTS, pos_statuses: [...DEFAULTS.pos_statuses] };
  for (const r of all('SELECT key, value FROM settings WHERE key NOT LIKE ?', 'limit.%')) {
    if (!(r.key in DEFAULTS)) continue;
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}
const setting = (key) => getSettings()[key];

function clean(key, v) {
  const num = (min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new AppError(`${key} must be a number from ${min} to ${max}`);
    return n;
  };
  switch (key) {
    case 'shop_name': case 'shop_phone': return String(v ?? '').trim().slice(0, 100);
    case 'timezone': if (!validTimezone(String(v))) throw new AppError('Unknown time zone. Use a name like America/New_York'); return String(v);
    case 'base_url': {
      const s = String(v ?? '').trim().replace(/\/+$/, '');
      if (!s) return '';
      let u; try { u = new URL(s); } catch { throw new AppError('The app address must be a full web address'); }
      if (!/^https?:$/.test(u.protocol)) throw new AppError('The app address must start with https://');
      return u.origin;
    }
    case 'review_url': return checkReviewUrl(v);
    case 'send_delay_hours': return num(0, 72);
    case 'quiet_start': case 'quiet_end': if (!TIME.test(String(v))) throw new AppError(`${key} must look like 09:00`); return String(v);
    case 'cooldown_days': return Math.round(num(0, 730));
    case 'reminder_count': return Math.round(num(0, 2));
    case 'reminder_delay_days': return num(1, 30);
    case 'stop_on_click': case 'pos_consent': return !!v;
    case 'channel_order': if (!['sms_first', 'email_first'].includes(v)) throw new AppError('channel_order must be sms_first or email_first'); return v;
    case 'pos_statuses':
      if (!Array.isArray(v) || !v.length) throw new AppError('Choose at least one OpenRepairPOS status');
      return v.map((s) => String(s).trim().slice(0, 60)).filter(Boolean).slice(0, 10);
    default: throw new AppError(`Unknown setting ${key}`);
  }
}

function updateSettings(patch, who) {
  if (!patch || typeof patch !== 'object') throw new AppError('Send the settings to change');
  if (patch.place_id) { patch = { ...patch, review_url: placeIdUrl(patch.place_id) }; delete patch.place_id; }
  const keys = Object.keys(patch);
  for (const k of keys) {
    if (BLOCKED_KEY.test(k)) throw new AppError('The parts supplier is built in and cannot be changed');
    if (!(k in DEFAULTS)) throw new AppError(`Unknown setting ${k}`);
  }
  const values = Object.fromEntries(keys.map((k) => [k, clean(k, patch[k])]));
  const s = { ...getSettings(), ...values };
  if (s.quiet_start >= s.quiet_end) throw new AppError('Quiet hours must start before they end (for example 09:00 to 20:00)');
  tx(() => {
    for (const [k, v] of Object.entries(values)) run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
    if (keys.length) audit.log('settings.updated', who, { keys });
  });
  return getSettings();
}

// Set once from the first request the app sees, so links in messages work without setup.
function rememberBaseUrl(origin) {
  if (!origin || setting('base_url')) return;
  try { run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', 'base_url', JSON.stringify(new URL(origin).origin)); } catch { /* ignore */ }
}

module.exports = { DEFAULTS, GOOGLE_HOSTS, getSettings, setting, updateSettings, checkReviewUrl, placeIdUrl, rememberBaseUrl, validTimezone };
