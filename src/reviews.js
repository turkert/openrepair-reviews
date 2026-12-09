// Reviews pasted in by the owner for reply drafting, and the rating and review count the owner
// reads off Google (entered by hand: the app does not connect to Google in this version).
const { all, get, run } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const S = require('./settings');
const T = require('./templates');
const audit = require('./audit');

const day = (t) => new Date(t).toISOString().slice(0, 10);

function list({ status } = {}) {
  return status ? all('SELECT * FROM reviews WHERE reply_status = ? ORDER BY id DESC LIMIT 200', status) : all('SELECT * FROM reviews ORDER BY id DESC LIMIT 200');
}
function getReview(id) { const r = get('SELECT * FROM reviews WHERE id = ?', id); if (!r) throw new AppError('Review not found', 404); return r; }

function add(body, who) {
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new AppError('Rating must be a whole number from 1 to 5');
  const text = String(body.body || '').slice(0, 5000);
  const id = run('INSERT INTO reviews (source, rating, author_name, body, review_time, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    String(body.source || 'google').slice(0, 30), rating, String(body.author_name || '').trim().slice(0, 100) || null, text,
    body.review_time ? String(body.review_time).slice(0, 40) : null, audit.actorOf(who), new Date(now()).toISOString()).lastInsertRowid;
  audit.log('review.added', who, { review_id: id, rating });
  return getReview(id);
}

// Picks the reply template that matches the rating and fills it in. The owner edits it and posts
// it on Google by hand, then marks it posted here.
function draft(id, body, who) {
  const r = getReview(id);
  const tpl = body && body.template_id ? T.getOne(Number(body.template_id))
    : get("SELECT * FROM templates WHERE kind = 'reply' AND active = 1 AND ? BETWEEN rating_min AND rating_max ORDER BY id DESC LIMIT 1", r.rating);
  if (!tpl || tpl.kind !== 'reply') throw new AppError('No reply template fits this rating. Add one under Templates');
  const s = S.getSettings();
  const name = String(r.author_name || '').trim().split(/\s+/)[0] || 'and thank you for the review';
  const text = T.render(tpl.body, { reviewer_name: name, shop_name: s.shop_name || 'our shop', shop_phone: s.shop_phone || 'the shop' });
  run("UPDATE reviews SET reply_text = ?, reply_status = 'drafted' WHERE id = ?", text, id);
  audit.log('review.drafted', who, { review_id: id, template_id: tpl.id });
  return { ...getReview(id), template: { id: tpl.id, name: tpl.name } };
}
function update(id, body, who) {
  getReview(id);
  if (body.reply_text !== undefined) run("UPDATE reviews SET reply_text = ?, reply_status = CASE WHEN reply_status = 'none' THEN 'drafted' ELSE reply_status END WHERE id = ?", String(body.reply_text).slice(0, 4000), id);
  if (body.reply_status !== undefined) {
    if (!['none', 'drafted', 'posted'].includes(body.reply_status)) throw new AppError('reply_status must be none, drafted or posted');
    run('UPDATE reviews SET reply_status = ? WHERE id = ?', body.reply_status, id);
  }
  audit.log('review.updated', who, { review_id: id });
  return getReview(id);
}
function remove(id, who) { getReview(id); run('DELETE FROM reviews WHERE id = ?', id); audit.log('review.deleted', who, { review_id: id }); return { ok: true }; }

function addSnapshot(body, who) {
  const rating = Number(body.rating); const count = Number(body.review_count);
  if (!(rating >= 1 && rating <= 5)) throw new AppError('Rating must be from 1 to 5');
  if (!Number.isInteger(count) || count < 0) throw new AppError('Review count must be a whole number');
  const d = body.day && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : day(now());
  run('INSERT INTO rating_snapshots (day, source, rating, review_count) VALUES (?, ?, ?, ?) ON CONFLICT(day, source) DO UPDATE SET rating = excluded.rating, review_count = excluded.review_count', d, 'google', Math.round(rating * 10) / 10, count);
  audit.log('rating.recorded', who, { day: d });
  return snapshots();
}
const snapshots = () => all('SELECT day, source, rating, review_count FROM rating_snapshots ORDER BY day DESC LIMIT 400');

module.exports = { list, getReview, add, draft, update, remove, addSnapshot, snapshots };
