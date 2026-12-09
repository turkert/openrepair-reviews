// The only place the app reads environment variables (Worker secrets and vars, or the Node.js
// environment). The list is fixed. There is no supplier entry and there never will be one:
// test/supplier.test.js fails if any other file reads process.env or if a supplier name shows up here.
const NAMES = Object.freeze([
  'SETUP_CODE', // optional: only someone with this code can create the first admin account
  'SESSION_SECRET', // optional: otherwise made once and kept in the shop's own database
  'PASSWORD_ITERATIONS',
  'RESEND_API_KEY', 'EMAIL_FROM', // optional: send emails automatically through the shop's own Resend account
  'TWILIO_SID', 'TWILIO_TOKEN', 'TWILIO_FROM', // optional: send texts automatically through the shop's own Twilio account
  'MESSAGE_WEBHOOK_URL', // optional: post each message to the shop's own URL, for any other provider
  'WEBHOOK_SECRET', // optional: checks hooks from OpenRepairPOS and signs our outbound webhooks
]);

let overrides = null; // tests only
function env(name) {
  if (!NAMES.includes(name)) throw new Error(`Unknown environment variable ${name}`);
  if (overrides && name in overrides) return overrides[name] || '';
  return (typeof process !== 'undefined' && process.env && process.env[name]) || '';
}
function setForTests(o) { overrides = o; }

module.exports = { env, NAMES, setForTests };
