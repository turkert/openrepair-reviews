// Inbound hooks: OpenRepairPOS, a generic hook for any other system (Zapier, Make, n8n, a POS),
// and Twilio's inbound messages for STOP.
const crypto = require('node:crypto');
const { kvGet, kvSet } = require('./db');
const { AppError } = require('./errors');
const { env } = require('./env');
const sig = require('./signature');
const S = require('./settings');
const R = require('./requests');
const audit = require('./audit');

// The generic hook URL carries a key, made once and kept in the shop's own database.
function hookKey() {
  let k = kvGet('inbound_key');
  if (!k) { k = `orrh_${crypto.randomBytes(18).toString('base64url')}`; kvSet('inbound_key', k); }
  return k;
}
function newHookKey(who) { kvSet('inbound_key', ''); const k = hookKey(); audit.log('hook.key_changed', who, {}); return k; }
function hookInfo(origin) {
  const base = R.baseUrl(origin);
  return {
    generic_url: `${base}/api/hooks/in/${hookKey()}`,
    openrepairpos_url: `${base}/api/hooks/openrepairpos`,
    openrepairpos_ready: !!env('WEBHOOK_SECRET'),
    twilio_url: `${base}/api/hooks/twilio`,
  };
}

const HOOK = { name: 'hook' };
function generic(key, body, origin) {
  if (!sig.safeEqual(String(key), hookKey())) throw new AppError('Unknown hook', 404);
  return R.createRequest({
    name: body.name, phone: body.phone, email: body.email, ticket_ref: body.ticket_ref || body.ticket || null, device: body.device || null, staff: body.staff || null,
    consent_sms: body.consent_sms === true, consent_email: body.consent_email === true, consent_source: body.consent_source || 'inbound hook', external_ref: body.external_ref || null,
  }, 'hook', HOOK, origin);
}

// OpenRepairPOS posts ticket.created and ticket.status_changed, signed with X-OpenRepairPOS-Signature.
// A request starts when a ticket moves to one of the shop's chosen statuses (default Completed).
function openRepairPos(rawBody, signature, origin) {
  const secret = env('WEBHOOK_SECRET');
  if (!secret) throw new AppError('Set WEBHOOK_SECRET (the same value in OpenRepairPOS and here) to use this hook', 503);
  if (!sig.checkBody(secret, rawBody, signature)) throw new AppError('Bad signature', 401);
  let p; try { p = JSON.parse(rawBody); } catch { throw new AppError('Invalid JSON'); }
  const d = p.data || {};
  if (p.event === 'test') return { ok: true, test: true };
  if (p.event === 'ticket.created') {
    if (d.number && d.device) kvSet(`pos_device:${d.number}`, String(d.device).slice(0, 100));
    return { ok: true, ignored: 'remembered the device' };
  }
  if (p.event !== 'ticket.status_changed') return { ok: true, ignored: p.event };
  const s = S.getSettings();
  if (!s.pos_statuses.includes(d.to)) return { ok: true, ignored: `status ${d.to}` };
  const c = d.customer || {};
  if (!c.name || (!c.phone && !c.email)) return { ok: true, ignored: 'no customer contact' };
  const consent = !!s.pos_consent;
  const out = R.createRequest({
    name: c.name, phone: c.phone, email: c.email, ticket_ref: d.number ? String(d.number) : null,
    device: d.number ? kvGet(`pos_device:${d.number}`) : null, consent_sms: consent, consent_email: consent,
    consent_source: consent ? 'OpenRepairPOS intake form' : null,
  }, 'pos', { name: 'OpenRepairPOS' }, origin);
  return { ok: true, request_id: out.id, status: out.status, duplicate: !!out.duplicate };
}

const STOP = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|revoke|optout)\s*$/i;
// Twilio posts each inbound text here. STOP and its other words put the number on the suppression list.
function twilio(url, params, signature) {
  if (!env('TWILIO_TOKEN')) throw new AppError('Twilio is not set up', 503);
  if (!sig.checkTwilio(env('TWILIO_TOKEN'), url, params, signature)) throw new AppError('Bad signature', 401);
  if (STOP.test(String(params.Body || '')) && params.From) R.suppress({ phone: params.From }, 'sms_stop', { name: 'twilio' });
  return '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
}

module.exports = { hookKey, newHookKey, hookInfo, generic, openRepairPos, twilio, STOP };
