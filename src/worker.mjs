// OpenRepair Reviews on Cloudflare (the one click "Deploy to Cloudflare" version).
// Static files (public/) are served by Cloudflare directly; the API, short links and health check
// come here. All data lives in one Durable Object with built in SQLite: one shop per deployment.
// Scheduled sends use the Durable Object alarm, so no Cron Trigger is needed.
import { DurableObject } from 'cloudflare:workers';
import { setDriver, migrate } from './db.js';
import { durableDriver } from './drivers/durable.js';
import { handle } from './app.js';
import { seed } from './templates.js';
import { processDue, nextDue } from './requests.js';
import { setRunner, settle } from './background.js';
import { setting } from './settings.js';

export class Shop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    setDriver(durableDriver(ctx.storage));
    migrate();
    seed();
    setRunner((p) => ctx.waitUntil(p));
  }

  // Point the alarm at the next due message (or clear it).
  async plan() {
    const t = nextDue();
    if (!t) { await this.ctx.storage.deleteAlarm(); return; }
    const at = Math.max(Date.parse(t), Date.now() + 1000);
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at || cur < Date.now()) await this.ctx.storage.setAlarm(at);
  }

  async fetch(request) {
    const res = await handle(request, (pathname) => this.env.ASSETS.fetch(new URL(pathname, request.url)), request.headers.get('cf-connecting-ip') || '');
    this.ctx.waitUntil(settle().then(() => this.plan()));
    return res;
  }

  async alarm() {
    await processDue(setting('base_url'));
    await this.plan();
  }
}

export default {
  fetch(request, env) {
    return env.SHOP.get(env.SHOP.idFromName('shop')).fetch(request);
  },
};
