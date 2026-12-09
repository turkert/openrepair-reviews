// Review requests end to end on Node.js: checks, timing, sending through mocked providers,
// reminders, clicks, opt-out, hooks, templates, cards, reviews, import and export.
const test = require('node:test');
const assert = require('node:assert');
const T = require('./helpers');

const NODE_ONLY = { skip: process.env.TEST_URL ? 'moves the clock or mocks providers: Node.js only' : false };
const IPHONE = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' };

let c;
const sent = []; // calls to mocked providers
const realFetch = globalThis.fetch;

test.before(async () => {
  await T.start();
  c = T.client();
  const st = await c.get('/api/status');
  if (st.data.setup_required) await c.post('/api/setup', { shop_name: 'Fix It Phones', name: 'Ann Owner', email: 'ann@example.com', password: 'password123' });
  else assert.equal((await c.post('/api/login', { email: 'ann@example.com', password: 'password123' })).status, 200);
  assert.equal((await c.put('/api/settings', { shop_name: 'Fix It Phones', review_url: 'https://g.page/r/fixit/review', timezone: 'America/Chicago', shop_phone: '(312) 555-0100', cooldown_days: 90 })).status, 200);
  if (process.env.TEST_URL) return;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.twilio.com/')) { sent.push({ provider: 'twilio', body: Object.fromEntries(new URLSearchParams(opts.body)) }); return Response.json({ sid: `SM${sent.length}` }, { status: 201 }); }
    if (u === 'https://api.resend.com/emails') { sent.push({ provider: 'resend', body: JSON.parse(opts.body) }); return Response.json({ id: `re_${sent.length}` }); }
    if (u.startsWith('https://hooks.example.com/')) { sent.push({ provider: 'hook', url: u, headers: opts.headers, body: JSON.parse(opts.body) }); return new Response('ok'); }
    return realFetch(url, opts);
  };
});
test.after(() => { globalThis.fetch = realFetch; require('../src/env').setForTests(null); T.stop(); });
const settle = async () => { if (!process.env.TEST_URL) await require('../src/background').settle(); else await new Promise((r) => setTimeout(r, 300)); };

test('a request without a provider lands on Ready to send, with device links', async () => {
  const r = (await c.post('/api/requests', { name: 'Bob Smith', phone: '312-555-0199', device: 'iPhone 13', send_now: true })).data;
  assert.equal(r.customer.phone, '+13125550199');
  await settle();
  const g = (await c.get(`/api/requests/${r.id}`)).data;
  assert.equal(g.status, 'ready');
  assert.match(g.compose.sms.body, /^Hi Bob, thanks for trusting Fix It Phones/);
  const links = (await c.get(`/api/requests/${r.id}/device-links`)).data;
  assert.ok(links.sms_ios.startsWith('sms:+13125550199&body='));
  assert.ok(links.sms_android.startsWith('sms:+13125550199?body='));
  assert.ok(links.whatsapp.startsWith('https://wa.me/13125550199?text='));
  const after = (await c.post(`/api/requests/${r.id}/sent-on-device`, { channel: 'sms' })).data;
  assert.equal(after.status, 'sent');
  assert.equal(after.step, 1);
  assert.equal(after.messages[0].provider, 'device');
  assert.ok(after.next_send_at, 'a reminder is planned');
});

test('every customer gets the same Google link; previews are not counted; public pages ask no rating', async () => {
  const r = (await c.post('/api/requests', { name: 'Dana Ray', email: 'dana@example.com', send_now: true })).data;
  const token = r.link.split('/r/')[1];
  const bot = await c.get(`/r/${token}`, { 'User-Agent': 'facebookexternalhit/1.1 Facebot Twitterbot/1.0' });
  assert.equal(bot.status, 302);
  assert.equal((await c.get(`/api/requests/${r.id}`)).data.clicks, 0);
  const hit = await c.get(`/r/${token}`, IPHONE);
  assert.equal(hit.status, 302);
  assert.equal(hit.headers.get('location'), 'https://g.page/r/fixit/review');
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  assert.equal(hit.headers.get('x-robots-tag'), 'noindex, nofollow');
  const g = (await c.get(`/api/requests/${r.id}`)).data;
  assert.equal(g.status, 'clicked');
  assert.equal(g.next_send_at, null);
  // No rating question, star picker or feedback form anywhere a customer can land.
  for (const p of [`/u/${token}`, '/r/not-a-real-token', '/c/nope1']) {
    const body = String((await c.get(p, IPHONE)).data);
    assert.doesNotMatch(body, /star|rating|rate us|how would you rate|feedback/i, p);
  }
});

test('opt-out link needs a button press, then the customer is never contacted again', async () => {
  const r = (await c.post('/api/requests', { name: 'Eve Park', phone: '3125550123', email: 'eve@example.com', send_now: true })).data;
  const token = r.link.split('/r/')[1];
  const page = await c.get(`/u/${token}`, IPHONE);
  assert.equal(page.status, 200);
  assert.equal((await c.get(`/api/customers/${r.customer.id}`)).data.suppressed, false, 'opening the page alone changes nothing');
  assert.equal((await c.post(`/u/${token}`, '')).status, 200);
  const cu = (await c.get(`/api/customers/${r.customer.id}`)).data;
  assert.equal(cu.suppressed, true);
  assert.equal((await c.get(`/api/requests/${r.id}`)).data.status, 'stopped');
  const again = (await c.post('/api/requests', { name: 'Eve Park', phone: '+1 312 555 0123' })).data;
  assert.equal(again.status, 'stopped');
  assert.equal(again.stopped_reason, 'opted_out');
  assert.equal((await c.post(`/api/requests/${again.id}/sent-on-device`, { channel: 'sms' })).status, 400);
});

test('cooldown: a customer who got a message is not asked again within the cooldown', async () => {
  const a = (await c.post('/api/requests', { name: 'Finn Gray', phone: '3125550150', send_now: true })).data;
  await settle();
  await c.post(`/api/requests/${a.id}/sent-on-device`, { channel: 'sms' });
  const b = (await c.post('/api/requests', { name: 'Finn Gray', phone: '3125550150' })).data;
  assert.equal(b.status, 'stopped');
  assert.equal(b.stopped_reason, 'cooldown');
});

test('templates refuse rewards and rating requests, and need {link}', async () => {
  for (const body of ['Leave us a review and get 10% off! {link}', 'Please leave us 5 stars {link}', 'Review us for a free screen protector {link}', 'Hi {first_name}, review us please']) {
    assert.equal((await c.post('/api/templates', { kind: 'request_sms', name: 'bad', body })).status, 400, body);
  }
  assert.equal((await c.post('/api/templates', { kind: 'request_sms', name: 'bad', body: 'Hi {nickname} {link}' })).status, 400);
  const ok = await c.post('/api/templates', { kind: 'reply', name: 'Short thanks', body: 'Thanks {reviewer_name}!', rating_min: 5, rating_max: 5 });
  assert.equal(ok.status, 200);
  assert.equal((await c.post('/api/cards', { headline: 'Scan for a discount' })).status, 400);
});

test('automatic sending through the shop own Twilio and Resend, with consent only', NODE_ONLY, async () => {
  const env = require('../src/env');
  env.setForTests({ TWILIO_SID: 'AC1', TWILIO_TOKEN: 'tok', TWILIO_FROM: '+13125550000', RESEND_API_KEY: 're_key', EMAIL_FROM: 'shop@example.com' });
  sent.length = 0;
  const noConsent = (await c.post('/api/requests', { name: 'Gina Hall', phone: '3125550160', send_now: true })).data;
  await settle();
  assert.equal((await c.get(`/api/requests/${noConsent.id}`)).data.status, 'ready', 'no consent: shop sends it by hand');
  assert.equal(sent.length, 0);
  const sms = (await c.post('/api/requests', { name: 'Hal Ito', phone: '3125550170', consent_sms: true, send_now: true })).data;
  await settle();
  const g = (await c.get(`/api/requests/${sms.id}`)).data;
  assert.equal(g.status, 'sent');
  assert.equal(sent[0].provider, 'twilio');
  assert.equal(sent[0].body.To, '+13125550170');
  assert.match(sent[0].body.Body, /Reply STOP to opt out\.$/);
  const em = (await c.post('/api/requests', { name: 'Ivy Jo', email: 'ivy@example.com', consent_email: true, send_now: true })).data;
  await settle();
  assert.equal((await c.get(`/api/requests/${em.id}`)).data.status, 'sent');
  const mail = sent.find((s) => s.provider === 'resend').body;
  assert.equal(mail.to[0], 'ivy@example.com');
  assert.match(mail.text, /To stop these emails: .*\/u\//);
  assert.match(mail.headers['List-Unsubscribe'], /\/u\//);
  env.setForTests(null);
});

test('timing: the first message waits for the delay and the sending hours; a reminder follows', NODE_ONLY, async () => {
  const clock = require('../src/clock');
  const R = require('../src/requests');
  const env = require('../src/env');
  env.setForTests({ TWILIO_SID: 'AC1', TWILIO_TOKEN: 'tok', TWILIO_FROM: '+13125550000' });
  await c.put('/api/settings', { send_delay_hours: 2, quiet_start: '09:00', quiet_end: '20:00', reminder_count: 1, reminder_delay_days: 3 });
  // Every planned time falls inside 09:00 to 20:00 Chicago time.
  for (const h of [0, 5, 13, 19, 23]) {
    const t = Date.UTC(2026, 5, 10, h, 7);
    const at = R.inSendingHours(t + 2 * 3600e3);
    const local = R.localTime(at, 'America/Chicago');
    assert.ok(local >= '09:00' && local < '20:00', `${h}: ${local}`);
    assert.ok(at >= t + 2 * 3600e3);
  }
  sent.length = 0;
  const r = (await c.post('/api/requests', { name: 'Jon Kim', phone: '3125550180', consent_sms: true })).data;
  await settle();
  assert.equal((await c.get(`/api/requests/${r.id}`)).data.status, 'waiting');
  assert.equal(sent.length, 0);
  clock.advanceForTests(Date.parse(r.next_send_at) - clock.now() + 1000);
  await R.processDue('http://shop.test');
  const s1 = (await c.get(`/api/requests/${r.id}`)).data;
  assert.equal(s1.status, 'sent');
  assert.equal(sent.length, 1);
  assert.ok(Date.parse(s1.next_send_at) - Date.parse(s1.sent_at) >= 3 * 864e5 - 1);
  clock.advanceForTests(Date.parse(s1.next_send_at) - clock.now() + 1000);
  await R.processDue('http://shop.test');
  const s2 = (await c.get(`/api/requests/${r.id}`)).data;
  assert.equal(s2.step, 2);
  assert.equal(s2.next_send_at, null, 'one reminder at most');
  assert.match(sent[1].body.Body, /quick review/);
  clock.resetForTests();
  env.setForTests(null);
});

test('a provider error marks the request failed and it can be retried', NODE_ONLY, async () => {
  const env = require('../src/env');
  env.setForTests({ MESSAGE_WEBHOOK_URL: 'https://down.example.com/send' });
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, o) => (String(url).startsWith('https://down.example.com') ? new Response('no', { status: 502 }) : prev(url, o));
  const r = (await c.post('/api/requests', { name: 'Kai Lo', phone: '3125550190', consent_sms: true, send_now: true })).data;
  await settle();
  const g = (await c.get(`/api/requests/${r.id}`)).data;
  assert.equal(g.status, 'failed');
  assert.match(g.messages[0].error, /502/);
  globalThis.fetch = prev;
  env.setForTests({ MESSAGE_WEBHOOK_URL: 'https://hooks.example.com/send' });
  await c.post(`/api/requests/${r.id}/retry`);
  await settle();
  assert.equal((await c.get(`/api/requests/${r.id}`)).data.status, 'sent');
  env.setForTests(null);
});

test('OpenRepairPOS hook: signed, chosen status only, one request per ticket', NODE_ONLY, async () => {
  const env = require('../src/env');
  const { signBody } = require('../src/signature');
  env.setForTests({ WEBHOOK_SECRET: 'shared-secret' });
  const post = (p) => { const body = JSON.stringify(p); return c.post('/api/hooks/openrepairpos', body, { 'Content-Type': 'application/json', 'X-OpenRepairPOS-Signature': signBody('shared-secret', body) }); };
  const created = { event: 'ticket.created', at: 'x', data: { number: 'T-1001', device: 'Apple iPhone 14', customer: { name: 'Lia Moss', phone: '3125550200' } } };
  assert.equal((await post(created)).data.ignored, 'remembered the device');
  const body = JSON.stringify({ event: 'ticket.status_changed', data: { number: 'T-1001', to: 'Completed', customer: { name: 'Lia Moss', phone: '3125550200' } } });
  assert.equal((await c.post('/api/hooks/openrepairpos', body, { 'X-OpenRepairPOS-Signature': 'sha256=bad' })).status, 401);
  assert.equal((await post({ event: 'ticket.status_changed', data: { number: 'T-1001', to: 'In repair', customer: { name: 'Lia Moss', phone: '3125550200' } } })).data.ignored, 'status In repair');
  const r1 = (await post(JSON.parse(body))).data;
  assert.ok(r1.request_id);
  const req = (await c.get(`/api/requests/${r1.request_id}`)).data;
  assert.equal(req.source, 'pos');
  assert.equal(req.device, 'Apple iPhone 14');
  assert.equal(req.customer.consent_sms, false, 'POS customers count as consented only when the shop says so');
  assert.equal((await post(JSON.parse(body))).data.duplicate, true);
  env.setForTests(null);
});

test('generic hook with its key, and Twilio STOP with a valid signature', NODE_ONLY, async () => {
  const env = require('../src/env');
  const { twilioSignature } = require('../src/signature');
  const info = (await c.get('/api/hooks')).data;
  const key = info.generic_url.split('/api/hooks/in/')[1];
  assert.equal((await c.post('/api/hooks/in/wrong', { name: 'X', phone: '3125550210' })).status, 404);
  const r = await c.post(`/api/hooks/in/${key}`, { name: 'Max Nye', phone: '3125550210', consent_sms: true, ticket_ref: 'Z-9' });
  assert.equal(r.status, 200);
  assert.equal(r.data.source, 'hook');
  env.setForTests({ TWILIO_TOKEN: 'tw-token', TWILIO_SID: 'AC1', TWILIO_FROM: '+1' });
  const url = `${T.base}/api/hooks/twilio`;
  const params = { From: '+13125550210', Body: 'STOP', To: '+1' };
  const form = new URLSearchParams(params).toString();
  assert.equal((await c.post('/api/hooks/twilio', form, { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'bad' })).status, 401);
  const ok = await c.post('/api/hooks/twilio', form, { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': twilioSignature('tw-token', url, params) });
  assert.equal(ok.status, 200);
  assert.match(String(ok.data), /<Response>/);
  assert.equal((await c.get(`/api/customers/${r.data.customer.id}`)).data.suppressed, true);
  env.setForTests(null);
});

test('outbound webhooks are signed and logged', NODE_ONLY, async () => {
  const env = require('../src/env');
  const { signBody } = require('../src/signature');
  env.setForTests({ WEBHOOK_SECRET: 'out-secret' });
  assert.equal((await c.post('/api/webhooks', { url: 'http://insecure.example.com' })).status, 400);
  assert.equal((await c.post('/api/webhooks', { url: 'https://hooks.example.com/events', events: ['request.created'] })).status, 200);
  sent.length = 0;
  await c.post('/api/requests', { name: 'Nia Orr', phone: '3125550220' });
  await settle();
  const h = sent.find((s) => s.provider === 'hook' && s.body.event === 'request.created');
  assert.ok(h);
  assert.equal(h.headers['X-OpenRepair-Reviews-Signature'], signBody('out-secret', JSON.stringify(h.body)));
  const w = (await c.get('/api/webhooks')).data;
  assert.ok(w.deliveries.some((d) => d.status === 'delivered'));
  for (const x of w.webhooks) await c.del(`/api/webhooks/${x.id}`);
  env.setForTests(null);
});

test('counter cards count scans per card and redirect to the review link', async () => {
  const card = (await c.post('/api/cards', { name: 'Front counter' })).data;
  assert.match(card.link, /\/c\/[A-Za-z0-9_-]+$/);
  const code = card.link.split('/c/')[1];
  const s = await c.get(`/c/${code}`, IPHONE);
  assert.equal(s.status, 302);
  assert.equal(s.headers.get('location'), 'https://g.page/r/fixit/review');
  await c.get(`/c/${code}`, { 'User-Agent': 'Slackbot-LinkExpanding 1.0' });
  assert.equal((await c.get(`/api/cards/${card.id}`)).data.scans, 1);
  const svg = (await c.get(`/api/cards/${card.id}/qr.svg`)).data.svg;
  assert.match(svg, /^<svg /);
});

test('reply drafts follow the rating; ratings are recorded by hand', async () => {
  const five = (await c.post('/api/reviews', { rating: 5, author_name: 'Olga Pine', body: 'Fast and friendly' })).data;
  const d5 = (await c.post(`/api/reviews/${five.id}/draft`, {})).data;
  assert.match(d5.reply_text, /^Thank(s| you),? Olga/);
  const one = (await c.post('/api/reviews', { rating: 1, author_name: 'Pat Quinn', body: 'Took too long' })).data;
  const d1 = (await c.post(`/api/reviews/${one.id}/draft`, {})).data;
  assert.match(d1.reply_text, /sorry to hear this, Pat/);
  assert.match(d1.reply_text, /\+?\(?312\)? ?555-0100|555-0100/);
  assert.equal((await c.put(`/api/reviews/${one.id}`, { reply_status: 'posted' })).data.reply_status, 'posted');
  const snaps = (await c.post('/api/ratings', { rating: 4.8, review_count: 120 })).data;
  assert.equal(snaps[0].review_count, 120);
});

test('CSV import, exports without secrets, and dashboard counts', async () => {
  const csv = 'Name,Phone,Email,Ticket,Device\n"Quinn, Rae",312-555-0230,,C-1,Pixel 8\nSam Tate,,sam@example.com,C-2,\nNo Contact,,,C-3,\n';
  const res = (await c.post('/api/import/csv', { csv, consent_sms: false })).data;
  assert.equal(res.customers, 2);
  assert.equal(res.requests, 2);
  assert.deepStrictEqual(res.skipped, [{ row: 4, error: 'no phone or email' }]);
  const again = (await c.post('/api/import/csv', { csv })).data;
  assert.equal(again.requests, 0, 'the same tickets do not start twice');
  const exp = await c.get('/api/export.json');
  assert.equal(exp.status, 200);
  const text = JSON.stringify(exp.data);
  assert.doesNotMatch(text, /password_hash|session_secret|key_hash|inbound_key/);
  assert.equal(exp.data.app, 'openrepair-reviews');
  const csvOut = await c.get('/api/export/customers.csv');
  assert.match(String(csvOut.data), /^id,name,phone,email/);
  const d = (await c.get('/api/dashboard')).data;
  assert.ok(d.requests.created >= 5);
  assert.ok(d.waiting >= 2, 'the imported requests wait for their send time');
  assert.equal(d.setup.review_link, true);
});

test('review link must be a Google link', async () => {
  assert.equal((await c.put('/api/settings', { review_url: 'https://example.com/review' })).status, 400);
  assert.equal((await c.put('/api/settings', { review_url: 'http://g.page/r/x/review' })).status, 400);
  const p = await c.put('/api/settings', { place_id: 'ChIJN1t_tDeuEmsRUsoyG83frY4' });
  assert.equal(p.data.review_url, 'https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4');
  await c.put('/api/settings', { review_url: 'https://g.page/r/fixit/review' });
  assert.equal((await c.put('/api/settings', { quiet_start: '21:00', quiet_end: '08:00' })).status, 400);
});
