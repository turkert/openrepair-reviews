// Rate limits. Every request reaches the one shop database, so hits are counted exactly in the
// rate_hits table (bucket, window_start, count). Works the same on Node.js and Cloudflare.
const { get, run } = require('./db');
const { now } = require('./clock');
const { AppError } = require('./errors');

const MIN = 60e3;
// name: [max, window in ms]
const LIMITS = Object.freeze({
  login_email_ip: [10, 15 * MIN], // failed logins per email and IP address
  login_ip: [50, 60 * MIN], // failed logins per IP address, any email
  setup_ip: [10, 15 * MIN],
  link_ip: [120, 10 * MIN], // public short links (/r, /c, /u) per IP address
  hook_ip: [120, 10 * MIN], // inbound hooks per IP address
  api_key: [300, MIN],
});
const MESSAGES = { login_email_ip: 'Too many attempts. Try again in 15 minutes.', login_ip: 'Too many attempts. Try again later.' };

const windowOf = (ms, t) => Math.floor(t / ms) * ms;
const bucketOf = (name, key) => `${name}|${String(key).toLowerCase()}`;

function count(name, key) {
  const [, ms] = LIMITS[name];
  return get('SELECT count FROM rate_hits WHERE bucket = ? AND window_start = ?', bucketOf(name, key), windowOf(ms, now()))?.count || 0;
}
function check(name, key) {
  const [max, ms] = LIMITS[name];
  if (count(name, key) < max) return;
  const t = now();
  const retry = Math.max(1, Math.ceil((windowOf(ms, t) + ms - t) / 1000));
  throw new AppError(MESSAGES[name] || 'Too many requests. Try again later.', 429, { 'Retry-After': String(retry) });
}
function add(name, key) {
  const [, ms] = LIMITS[name];
  const t = now();
  run(`INSERT INTO rate_hits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + 1`, bucketOf(name, key), windowOf(ms, t));
  run('DELETE FROM rate_hits WHERE window_start < ?', t - 24 * 60 * MIN);
}
const hit = (name, key) => { check(name, key); add(name, key); };
const clear = (name, key) => run('DELETE FROM rate_hits WHERE bucket = ?', bucketOf(name, key));

module.exports = { LIMITS, check, add, hit, clear };
