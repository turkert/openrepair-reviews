// Counter cards: printable cards with the shop's QR code. Each card has its own short code
// (/c/CODE), so scans are counted per card. A scan stores only the time: no address, no device.
const { all, get, run } = require('./db');
const { AppError } = require('./errors');
const { now } = require('./clock');
const random = require('./random');
const S = require('./settings');
const hooks = require('./webhooks');
const audit = require('./audit');

const LAYOUTS = ['tent', 'sticker', 'receipt'];
const out = (c) => c && ({ ...c, archived: !!c.archived, scans: get('SELECT COUNT(*) AS n FROM clicks WHERE card_id = ?', c.id).n });

function list({ archived } = {}) {
  return all(`SELECT * FROM cards ${archived ? '' : 'WHERE archived = 0'} ORDER BY id`).map(out);
}
function getCard(id, origin) {
  const c = get('SELECT * FROM cards WHERE id = ?', id);
  if (!c) throw new AppError('Card not found', 404);
  const base = (S.setting('base_url') || origin || '').replace(/\/+$/, '');
  return { ...out(c), link: `${base}/c/${c.code}` };
}
function save(body, id, who, origin) {
  const cur = id ? get('SELECT * FROM cards WHERE id = ?', id) : null;
  if (id && !cur) throw new AppError('Card not found', 404);
  const name = String(body.name ?? cur?.name ?? 'Counter card').trim().slice(0, 60) || 'Counter card';
  const headline = String(body.headline ?? cur?.headline ?? 'How did we do?').trim().slice(0, 80);
  const subline = String(body.subline ?? cur?.subline ?? 'Scan to leave us a Google review. It takes a minute.').trim().slice(0, 140);
  const layout = body.layout ?? cur?.layout ?? 'tent';
  if (!LAYOUTS.includes(layout)) throw new AppError(`Layout must be one of ${LAYOUTS.join(', ')}`);
  if (!headline) throw new AppError('The card needs a headline');
  for (const t of [headline, subline]) {
    if (/discount|coupon|prize|reward|giveaway|% off|\b5 stars?\b|five stars?/i.test(t)) throw new AppError('A review card may not offer a reward or ask for a rating');
    if (/parts4cells/i.test(t)) throw new AppError('Supplier links are never printed on customer cards');
  }
  if (cur) run('UPDATE cards SET name = ?, headline = ?, subline = ?, layout = ?, archived = ? WHERE id = ?', name, headline, subline, layout, body.archived !== undefined ? !!body.archived : !!cur.archived, id);
  else id = run('INSERT INTO cards (name, headline, subline, layout, code, created_at) VALUES (?, ?, ?, ?, ?, ?)', name, headline, subline, layout, random.bytes(5).toString('base64url'), new Date(now()).toISOString()).lastInsertRowid;
  audit.log(cur ? 'card.updated' : 'card.created', who, { card_id: id });
  return getCard(id, origin);
}

function scan(code, isBot) {
  const c = get('SELECT * FROM cards WHERE code = ?', String(code));
  if (!c) return null;
  if (!isBot) {
    run('INSERT INTO clicks (card_id, target, at) VALUES (?, ?, ?)', c.id, 'google', new Date(now()).toISOString());
    hooks.emit('card.scanned', { card_id: c.id });
  }
  return { url: S.setting('review_url') || null, shop_name: S.setting('shop_name') };
}

module.exports = { LAYOUTS, list, getCard, save, scan };
