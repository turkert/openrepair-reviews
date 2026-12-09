// HMAC signatures for hooks: SHA-256 for OpenRepairPOS and our own webhooks, SHA-1 for Twilio.
const crypto = require('node:crypto');

const hmacHex = (secret, body) => crypto.createHmac('sha256', String(secret)).update(body).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// "sha256=<hex>", the header format of OpenRepairPOS and of our outbound webhooks.
const signBody = (secret, body) => `sha256=${hmacHex(secret, body)}`;
const checkBody = (secret, body, header) => !!secret && !!header && safeEqual(signBody(secret, body), header);

// Twilio: base64 HMAC-SHA1 of the full URL followed by each POST parameter name and value, sorted by name.
function twilioSignature(authToken, url, params) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return crypto.createHmac('sha1', String(authToken)).update(Buffer.from(data, 'utf8')).digest('base64');
}
const checkTwilio = (authToken, url, params, header) => !!authToken && !!header && safeEqual(twilioSignature(authToken, url, params), header);

module.exports = { signBody, checkBody, twilioSignature, checkTwilio, safeEqual };
