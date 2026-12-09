// Work that should finish after the answer is sent (webhooks, message sends started by a short
// link). Node.js just lets the promise run; Cloudflare passes ctx.waitUntil so it is not cut off.
let runner = (p) => { p.catch((e) => console.error('Background task failed:', e && e.message)); };
const pending = new Set();
function background(promise) {
  const p = Promise.resolve(promise).catch((e) => console.error('Background task failed:', e && e.message));
  pending.add(p); p.finally(() => pending.delete(p));
  runner(p);
}
function setRunner(fn) { runner = fn; }
// Tests: wait until everything started so far has finished.
async function settle() { while (pending.size) await Promise.all([...pending]); }

module.exports = { background, setRunner, settle };
