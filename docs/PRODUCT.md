# OpenRepair Reviews: what it does today

Version 0.1.0. This page lists what is built. Anything not listed here is not built yet; the last section names what we are working on.

## Requests
- Start a request from the staff app (name, phone, email, consent, ticket, device, staff member, now or later), a CSV file, the REST API (`POST /api/requests` with an API key), the generic hook (`POST /api/hooks/in/KEY`) or OpenRepairPOS (`POST /api/hooks/openrepairpos`).
- Checks, in order: do not contact list, opt-out, cooldown (default 90 days), a phone or email exists. A stopped request shows its reason.
- Timing: send delay after the repair (default 2 hours), only inside sending hours in the shop's time zone (default 9:00 to 20:00), reminders (default 1 after 3 days, at most 2), no reminder once the customer opened the link (can be turned off). "Now" skips the delay for a customer at the counter.
- Statuses: waiting, ready (to send from the shop phone), sent, clicked, done, stopped, failed. Failed and stopped requests can be retried.

## Sending
- Without any provider: the Ready to send list opens the shop phone's text app (iPhone and Android forms), WhatsApp or the mail app with the message filled in, and records the send.
- With the shop's own Twilio account: texts go out automatically to customers who agreed to texts, ending with "Reply STOP to opt out." Twilio's incoming message hook puts STOP replies on the do not contact list.
- With the shop's own Resend account: emails go out automatically to customers who agreed to email, with an unsubscribe link and a List-Unsubscribe header.
- With a message webhook: every automatic message is posted to the shop's own URL, signed when `WEBHOOK_SECRET` is set.

## The customer side
- `/r/TOKEN` counts the open (not link previews) and goes straight to the shop's Google review link. Every customer gets the same link.
- `/u/TOKEN` asks the customer to press a button to stop messages, so mail scanners cannot unsubscribe anyone.
- `/c/CODE` is a counter card's QR link, counted per card.
- These pages are never cached or indexed and carry no rating question and no supplier link.

## Templates
- Request and reminder templates for text and email, and reply templates by star range. Placeholders: {first_name}, {shop_name}, {shop_phone}, {link}, {device}, {reviewer_name}.
- Request and reminder templates must contain {link}. Wording that offers a reward or asks for a certain rating is refused.

## Counter cards
- Table tent, square sticker or receipt strip, with headline, small text and the QR code drawn by the app. Print from the browser.

## Reviews
- Paste a review and get a reply draft from the matching template; edit, copy into Google, mark it answered.
- Record the Google rating and review count by hand; the dashboard shows the trend.

## Shop and data
- Roles: tech (requests, customers, reviews), manager (settings, templates, cards, import, CSV export), admin (staff, API keys, webhooks, JSON export and import, removing someone from the do not contact list).
- API keys act as a manager, or read only. Cookie writes must come from the app itself.
- Outbound webhooks: request.created, request.sent, request.clicked, request.stopped, customer.opted_out, card.scanned. Signed with `X-OpenRepair-Reviews-Signature`, three tries, delivery log for 30 days.
- Export everything as JSON (no passwords, keys or secrets) or each table as CSV. A JSON export imports into a fresh shop.
- Audit log of changes, with ids and field names only.

## MCP server
- `POST /mcp` speaks MCP over Streamable HTTP (JSON responses, no session kept). It needs an API key in `Authorization: Bearer`; calls from other websites are refused.
- 15 tools: dashboard, requests (list, get, create, stop), customers, do not contact list, reviews (list, add, draft reply, save reply), ratings (list, record), templates and counter cards.
- Each tool calls the matching REST route with the caller's key, so roles, read only keys, the checks on requests and the audit log are the same.

## Parts and supplies
Staff screens link to the Parts4Cells catalog for parts and supplies: a parts search on the staff dashboard, a parts link on requests that name a device, a supplies link on the counter card screen, and `GET /api/supplies`. Staff side only, and the app sends no data to it.

## We are working on it
- Reading Google reviews automatically and posting replies.
- Private feedback form, website review widget, review credit per staff member.
