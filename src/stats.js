// The dashboard numbers. Counts only; nothing here leaves the shop's own app.
const { all, get } = require('./db');
const { now } = require('./clock');
const P = require('./providers');
const R = require('./reviews');
const S = require('./settings');

function dashboard({ days } = {}) {
  const d = Math.min(Math.max(Number(days) || 30, 1), 365);
  const since = new Date(now() - d * 864e5).toISOString();
  const n = (sql, ...p) => get(sql, ...p).n;
  const created = n('SELECT COUNT(*) AS n FROM requests WHERE created_at >= ?', since);
  const sent = n('SELECT COUNT(*) AS n FROM requests WHERE created_at >= ? AND step > 0', since);
  const clicked = n('SELECT COUNT(*) AS n FROM requests WHERE created_at >= ? AND clicked_at IS NOT NULL', since);
  const stopped = all("SELECT stopped_reason AS reason, COUNT(*) AS n FROM requests WHERE created_at >= ? AND status = 'stopped' GROUP BY stopped_reason", since);
  const optedOut = n('SELECT COUNT(*) AS n FROM suppressions WHERE at >= ?', since);
  const scans = all('SELECT c.id, c.name, COUNT(k.id) AS scans FROM cards c LEFT JOIN clicks k ON k.card_id = c.id AND k.at >= ? WHERE c.archived = 0 GROUP BY c.id ORDER BY c.id', since);
  const byStaff = all("SELECT COALESCE(staff, 'Not set') AS staff, COUNT(*) AS created, SUM(step > 0) AS sent, SUM(clicked_at IS NOT NULL) AS clicked FROM requests WHERE created_at >= ? GROUP BY COALESCE(staff, 'Not set') ORDER BY created DESC LIMIT 20", since);
  const perDay = all('SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS created, SUM(clicked_at IS NOT NULL) AS clicked FROM requests WHERE created_at >= ? GROUP BY day ORDER BY day', since);
  const s = S.getSettings();
  return {
    days: d,
    requests: { created, sent, clicked, click_rate: sent ? Math.round((clicked / sent) * 1000) / 10 : 0, stopped },
    ready_to_send: n("SELECT COUNT(*) AS n FROM requests WHERE status = 'ready'"),
    failed: n("SELECT COUNT(*) AS n FROM requests WHERE status = 'failed'"),
    waiting: n("SELECT COUNT(*) AS n FROM requests WHERE status IN ('waiting') OR (status = 'sent' AND next_send_at IS NOT NULL)"),
    opted_out: optedOut,
    card_scans: scans,
    by_staff: byStaff.map((r) => ({ ...r, sent: Number(r.sent || 0), clicked: Number(r.clicked || 0) })),
    per_day: perDay.map((r) => ({ ...r, clicked: Number(r.clicked || 0) })),
    ratings: R.snapshots().slice(0, 60),
    reviews_to_answer: n("SELECT COUNT(*) AS n FROM reviews WHERE reply_status <> 'posted'"),
    setup: { review_link: !!s.review_url, shop_name: !!s.shop_name, sending: P.status() },
  };
}

module.exports = { dashboard };
