# Changelog

## Unreleased

- MCP server at `/mcp` (Streamable HTTP) with 15 tools for requests, customers, the do not contact list, reviews, reply drafts, ratings, templates and cards. Uses the shop's API keys and the same rules as the REST API.

## 0.1.0 (2026-12-09)

First release.

- Review requests from the counter, CSV import, the REST API, a generic inbound hook and OpenRepairPOS (ticket status changes, signed, once per ticket).
- Sending from the shop's own phone (text, WhatsApp and email links on the Ready to send list), or automatically through the shop's own Twilio, Resend or message webhook.
- Send delay, sending hours in the shop's time zone, up to two reminders, cooldown, stop on click.
- Consent per channel, Twilio STOP hook, email unsubscribe button, do not contact list.
- Same Google link for every customer; templates refuse rewards and rating requests.
- QR counter cards with scan counts per card, printable in three layouts.
- Reply drafts by star rating from editable reply templates; Google rating recorded by hand.
- Dashboard with requests, sends, link opens, card scans, results per staff member and rating trend.
- Staff accounts with three roles, API keys, signed outbound webhooks, audit log, JSON and CSV export, JSON import into a fresh shop.
- Staff-side links to the Parts4Cells catalog for parts and supplies.
- Runs on Cloudflare (Worker and Durable Object with SQLite, one click deploy) and on Node.js 22.5 or newer.
