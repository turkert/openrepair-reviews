// Message providers. All of them belong to the shop: its own Twilio account for texts, its own
// Resend account for email, or its own webhook URL for any other provider. With none set up,
// messages go out from the shop's own phone or mail app (see the Ready to send list).
//
// The connector types are exactly these four and nothing else: there is no parts supplier type.
const { env } = require('./env');
const { signBody } = require('./signature');

const CONNECTOR_TYPES = Object.freeze(['email', 'sms', 'webhook', 'device']);

const twilioReady = () => !!(env('TWILIO_SID') && env('TWILIO_TOKEN') && env('TWILIO_FROM'));
const resendReady = () => !!(env('RESEND_API_KEY') && env('EMAIL_FROM'));
const webhookReady = () => !!env('MESSAGE_WEBHOOK_URL');

// Which provider would send a message on this channel automatically, or null.
function providerFor(channel) {
  if (channel === 'sms') return twilioReady() ? 'twilio' : webhookReady() ? 'webhook' : null;
  if (channel === 'email') return resendReady() ? 'resend' : webhookReady() ? 'webhook' : null;
  return null;
}

function status() {
  return {
    connector_types: [...CONNECTOR_TYPES],
    sms: twilioReady() ? 'twilio' : webhookReady() ? 'webhook' : 'device',
    email: resendReady() ? 'resend' : webhookReady() ? 'webhook' : 'device',
    twilio: twilioReady(), resend: resendReady(), message_webhook: webhookReady(),
    email_from: resendReady() ? env('EMAIL_FROM') : '',
  };
}

const STOP_LINE = 'Reply STOP to opt out.';

// msg: { channel, to, subject, body, unsubscribe_url, request_id }. Returns { ref } or throws.
async function send(provider, msg) {
  if (provider === 'twilio') {
    const sid = env('TWILIO_SID');
    const body = /\bstop\b/i.test(msg.body) ? msg.body : `${msg.body}\n${STOP_LINE}`;
    const form = new URLSearchParams({ To: msg.to, From: env('TWILIO_FROM'), Body: body });
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${env('TWILIO_TOKEN')}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(), signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Twilio answered ${r.status}${data.message ? `: ${data.message}` : ''}`);
    return { ref: data.sid || null, body };
  }
  if (provider === 'resend') {
    const text = `${msg.body}\n\nTo stop these emails: ${msg.unsubscribe_url}`;
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env('EMAIL_FROM'), to: [msg.to], subject: msg.subject, text, headers: { 'List-Unsubscribe': `<${msg.unsubscribe_url}>` } }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend answered ${r.status}${data.message ? `: ${data.message}` : ''}`);
    return { ref: data.id || null, body: text };
  }
  if (provider === 'webhook') {
    const payload = JSON.stringify({ channel: msg.channel, to: msg.to, subject: msg.subject || null, body: msg.body, unsubscribe_url: msg.unsubscribe_url, request_id: msg.request_id });
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'OpenRepair-Reviews-Webhook' };
    if (env('WEBHOOK_SECRET')) headers['X-OpenRepair-Reviews-Signature'] = signBody(env('WEBHOOK_SECRET'), payload);
    const r = await fetch(env('MESSAGE_WEBHOOK_URL'), { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`The message webhook answered ${r.status}`);
    return { ref: null, body: msg.body };
  }
  throw new Error(`Unknown provider ${provider}`);
}

module.exports = { CONNECTOR_TYPES, providerFor, status, send, STOP_LINE };
