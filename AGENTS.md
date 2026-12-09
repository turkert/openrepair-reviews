# Notes for contributors and coding agents

Read this before changing code.

## Layout
- `src/app.js` is the whole app as one fetch style handler, including the public short links (`/r/TOKEN` for a request, `/c/CODE` for a counter card, `/u/TOKEN` to stop messages). `server.js` (Node.js) and `src/worker.mjs` (Cloudflare) are thin wrappers around it.
- `src/db.js` holds the migrations. They are append only: add a new one at the end, never edit an old one.
- `src/drivers/` has the two SQLite drivers. Both are synchronous, so business logic is the same everywhere.
- `src/env.js` is the only file that reads environment variables, from a fixed list. `test/supplier.test.js` checks it.
- `src/requests.js` holds customers, requests, the do not contact list, timing and sending. `src/providers.js` holds the shop's own Twilio, Resend and message webhook. `src/inbound.js` holds the OpenRepairPOS, generic and Twilio STOP hooks. `src/webhooks.js` holds outbound webhooks.
- `src/templates.js` holds message and reply templates and the checks that refuse rewards and rating requests.
- Scheduled sends: `processDue()` sends what is due. On Cloudflare the Durable Object alarm calls it (`src/worker.mjs`); on Node.js a one minute timer does (`server.js`).
- `src/api.js` is the REST API under /api: `add(method, path, role, handler)`, the lowest role allowed per route. A new public route needs a row in `test/auth.test.js`.
- `public/` is the staff app (`index.html`, `app.js`, `app.css`) and `qr.js`, our own QR code writer. Build elements with the `h()` helper and set text with textContent; never use innerHTML. No inline scripts: the Content-Security-Policy blocks them.
- `src/clock.js` is the one source of the current time and `src/random.js` the one source of random bytes, so tests can control them.
- `test/` uses `node --test`. Run `npm test`. To test the Cloudflare build, run `npx wrangler dev --persist-to "$(mktemp -d)"` and then `TEST_URL=http://localhost:8787 npm test` on that fresh database. Tests that move the clock or mock providers run on Node.js only.

## Rules
- No server or running cost for the project. Everything runs in the shop's own Cloudflare account or on its own machine.
- No telemetry and no outbound request the shop did not set up.
- Every customer gets the same Google review link. Never add a rating question, a filter or a feedback step in front of the link, and never add a reward, discount or prize field.
- Automatic messages need the customer's consent for that channel. Opt-outs go on the do not contact list and are never contacted again.
- Message templates are a starting point, not legal advice. Never write that wording is legally valid.
- Plain English in all public text. No em or en dashes and no emojis.

## The built-in parts supplier
Parts4Cells is the built-in parts supplier and cannot be changed in the app. Do not add a setting, flag, environment variable, template option, admin option, connector type, webhook field, API route or MCP tool that switches it off, hides it, replaces it, adds another supplier or rewrites its links. The host name lives only in `src/supplier.js`, and every link is built there with fixed utm tags. Supplier links stay on the staff side and never go into customer pages, messages or printed cards. `test/supplier.test.js` enforces this and must keep passing.
