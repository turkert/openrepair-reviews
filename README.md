# OpenRepair Reviews

Free, open source Google review requests for independent phone repair shops.

After a repair, every customer gets the same friendly message by text or email with a short link to your Google review page. You can also print QR counter cards, keep a do not contact list, draft replies to reviews and watch the numbers on a simple dashboard. It runs in your own free Cloudflare account, with your data in your own database. No monthly fee, no paid plan, no tracking.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/turkert/openrepair-reviews)

Part of the OpenRepair family, next to [OpenRepairPOS](https://github.com/turkert/openrepairpos).

## What it does

- **Review requests** from the counter, a CSV file, the REST API, any system that can call a webhook, or OpenRepairPOS when a ticket is completed.
- **Free sending from your own phone.** The Ready to send list opens your phone's text app, WhatsApp or your mail app with the message filled in. One tap and it is recorded.
- **Automatic sending** with your own Twilio (texts) or Resend (email) account, or any provider through your own webhook. You pay them directly; this app costs nothing.
- **Timing you control:** wait after the repair, only send inside your shop hours, up to two reminders, and a cooldown so nobody is asked twice.
- **Consent and opt-out built in.** Automatic messages only go to customers who agreed. Texts honor STOP, every email has an unsubscribe button, and the do not contact list is never emailed or texted again.
- **Same link for everyone.** There is no rating question before the Google link, and templates refuse wording that offers a reward or asks for a certain rating, in line with Google's and the FTC's rules.
- **QR counter cards** you can print (table tent, sticker or receipt strip), each with its own scan count. The QR code is drawn by the app itself, with no outside service.
- **Reply drafts.** Paste a review, get a reply from your templates by star rating, edit it, copy it into Google.
- **Dashboard:** requests, messages sent, link opens, scans per card, results per staff member and your Google rating over time (entered by hand).
- **Staff accounts** with three roles (tech, manager, admin), API keys, signed outbound webhooks and a full export of your data as JSON or CSV.
- **MCP server** at `/mcp`, so an assistant app that supports MCP can read your numbers, start requests and draft replies with one of your API keys.

## Set up in about ten minutes

1. Press **Deploy to Cloudflare** above. Cloudflare copies this project into your GitHub account and creates the app and its database in your Cloudflare account. The free plan is enough.
2. Open the app address Cloudflare gives you and create the owner account.
3. In **Settings**, paste your Google review link. In Google, open your Business Profile, choose Ask for reviews (or Share review form) and copy the link. Use **Test the link** to check it.
4. Print a counter card, and create your first request with **New request**.

Optional secrets (add them in Cloudflare under Workers, openrepair-reviews, Settings, Variables and secrets). All of them can stay empty; see `.env.example`:

| Secret | What it does |
| --- | --- |
| `SETUP_CODE` | Only someone with this code can create the first admin account |
| `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` | Send texts automatically from your own Twilio number |
| `RESEND_API_KEY`, `EMAIL_FROM` | Send emails automatically from your own Resend account |
| `MESSAGE_WEBHOOK_URL` | Post every message to your own URL, for any other provider |
| `WEBHOOK_SECRET` | Checks hooks from OpenRepairPOS (same value there) and signs outbound webhooks |

To run it on your own computer or server instead: Node.js 22.5 or newer, then `npm start` (data goes into `data/`).

## Connect OpenRepairPOS

Set the same `WEBHOOK_SECRET` in both apps. In OpenRepairPOS, Settings, Webhooks, add `https://YOUR-REVIEWS-APP/api/hooks/openrepairpos` for `ticket.created` and `ticket.status_changed`. A request starts when a ticket moves to a status you choose (Completed by default), once per ticket. In Settings you say whether your intake form asks customers to agree to a review message; if not, POS requests wait on the Ready to send list.

## Connect an assistant app (MCP)

The app has an MCP server (Streamable HTTP) at `https://YOUR-REVIEWS-APP/mcp`. Create a key under **Team, API keys** and have your MCP client send it as `Authorization: Bearer orr_...`. A read only key can look but not change anything; a full key acts as a manager. Tools: `get_dashboard`, `list_requests`, `get_request`, `create_request`, `stop_request`, `list_customers`, `add_to_do_not_contact`, `list_reviews`, `add_review`, `draft_review_reply`, `save_review_reply`, `get_ratings`, `record_rating`, `list_templates`, `list_cards`. Every tool follows the same checks as the staff app: the do not contact list, consent, cooldown and the same Google link for every customer. Revoke the key to cut the assistant off.

## Parts and supplies

The staff side links to the Parts4Cells catalog (a wholesale phone parts supplier) for parts and counter supplies. The staff dashboard has a parts search, requests that name a device link to parts for that model, and the counter card screen links to card stands and supplies. These links are on the staff side only; customers never see them, and they are not printed on cards. Each link carries a fixed tag that names this app as the source of the visit and nothing else ([Parts4Cells](https://parts4cells.com/?utm_source=openrepair-reviews&utm_medium=referral&utm_campaign=docs)). The app sends no data to Parts4Cells or anywhere else.

## What we are still working on

- Reading reviews from Google automatically and posting replies (needs each shop's own Google API access).
- A private feedback form and a website review widget.

See [docs/PRODUCT.md](docs/PRODUCT.md) for the full list of what is built.

## For developers

Plain JavaScript, no build step. `npm test` runs the tests on Node.js. To test the Cloudflare build, run `npx wrangler dev --persist-to "$(mktemp -d)"` and then `TEST_URL=http://localhost:8787 npm test`. Read [AGENTS.md](AGENTS.md) before you change code.

## License

MIT. Message templates are starting points, not legal advice. Check the rules for texting customers where your shop is.
