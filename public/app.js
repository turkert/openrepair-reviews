// OpenRepair Reviews staff app: setup, sign in, dashboard, new review request, requests with the
// Ready to send list, customers, counter cards, reviews and reply drafts, templates and settings.
// Plain JavaScript with no build step. Every value from the server is shown with textContent,
// never as HTML, and the page runs no inline script (see the Content-Security-Policy in src/app.js).
(function () {
  'use strict';

  const view = document.getElementById('view');
  const menu = document.getElementById('menu');
  const state = { me: null, status: null, supplier: null, settings: null };

  // ---------- helpers

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'on') { for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn); continue; }
      if (k === 'text') { el.textContent = v; continue; }
      el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  class ApiError extends Error { constructor(m, s) { super(m); this.status = s; } }
  async function api(method, path, body) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let r;
    try { r = await fetch('/api' + path, opts); } catch { throw new ApiError('Cannot reach the app. Check the internet connection and try again.', 0); }
    let data = null;
    const type = r.headers.get('content-type') || '';
    if (type.includes('json')) { try { data = await r.json(); } catch { data = null; } } else data = await r.text();
    if (r.status === 401 && !['/login', '/me'].includes(path)) { state.me = null; showLogin(); throw new ApiError('Please sign in again.', 401); }
    if (!r.ok) throw new ApiError((data && data.error) || `The app answered with status ${r.status}`, r.status);
    return data;
  }
  const RANK = { tech: 1, manager: 2, admin: 3 };
  const can = (role) => state.me && RANK[state.me.role] >= RANK[role];
  const when = (t) => { if (!t) return ''; const d = new Date(t); return Number.isNaN(d.getTime()) ? t : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); };
  const errorBox = () => h('p', { class: 'error', role: 'alert' });
  const showError = (box, e) => { box.textContent = e && e.message ? e.message : String(e); };
  const okBox = () => h('p', { class: 'ok', role: 'status' });
  function formData(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else if (el.type === 'file') continue;
      else if (el.type === 'number') out[el.name] = el.value === '' ? undefined : Number(el.value);
      else out[el.name] = el.value;
    }
    return out;
  }
  function field(label, input, hint) { return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null); }
  function check(label, input) { return h('label', { class: 'check' }, input, h('span', {}, label)); }
  function card(...kids) { return h('section', { class: 'card' }, ...kids); }
  function setView(...kids) { view.replaceChildren(...kids); window.scrollTo(0, 0); }
  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); const t = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = t; }, 1500); } catch { window.prompt('Copy this text:', text); }
  }
  const STATUS_TEXT = { waiting: 'Waiting', ready: 'Ready to send', sent: 'Sent', clicked: 'Opened the link', done: 'Done', stopped: 'Stopped', failed: 'Failed' };
  const REASON_TEXT = { opted_out: 'customer opted out', cooldown: 'asked recently (cooldown)', no_contact: 'no phone or email', staff: 'stopped by staff' };
  const badge = (s) => h('span', { class: `badge s-${s}` }, STATUS_TEXT[s] || s);

  // ---------- the built-in parts supplier (links come from the server; see src/supplier.js)

  function supplierLink(placement, query) {
    const s = state.supplier;
    if (!s) return '#';
    return query ? s.search_base[placement].replace('{query}', encodeURIComponent(query)) : s.links[placement];
  }
  function drawSupplies() {
    const panel = document.getElementById('supplies');
    if (!state.me || !state.supplier) { panel.hidden = true; return; }
    panel.hidden = false;
    document.getElementById('supplies-store').href = supplierLink('supplies_panel');
  }
  document.getElementById('supplies-search').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    window.open(supplierLink('supplies_panel', q), '_blank', 'noopener');
  });
  function requestDeviceParts(device) {
    const node = document.getElementById('tpl-request-device').content.firstElementChild.cloneNode(true);
    const a = node.querySelector('a');
    a.href = supplierLink('request_device', device);
    a.textContent = `Find parts for ${device}`;
    return node;
  }
  function cardsScreenParts() {
    const node = document.getElementById('tpl-cards-screen').content.firstElementChild.cloneNode(true);
    node.querySelector('a').href = supplierLink('cards_screen');
    return node;
  }

  // ---------- start, setup and sign in

  async function start() {
    try { state.status = await api('GET', '/status'); } catch (e) { setView(card(h('h1', {}, 'Cannot reach the app'), h('p', {}, e.message))); return; }
    document.getElementById('version').textContent = `OpenRepair Reviews ${state.status.version}`;
    if (state.status.setup_required) return showSetup();
    try { state.me = await api('GET', '/me'); } catch { state.me = null; }
    if (!state.me) return showLogin();
    await afterLogin();
  }
  async function afterLogin() {
    menu.hidden = false;
    try { state.supplier = await api('GET', '/supplies/links'); } catch { state.supplier = null; }
    drawSupplies();
    route();
  }
  function showSetup() {
    menu.hidden = true; drawSupplies();
    const err = errorBox();
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      try { state.me = await api('POST', '/setup', formData(form)); await afterLogin(); location.hash = '#/settings'; } catch (x) { showError(err, x); }
    } } },
    field('Shop name', h('input', { name: 'shop_name', required: true, maxlength: 100 })),
    field('Your name', h('input', { name: 'name', required: true })),
    field('Your email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username' })),
    field('Password', h('input', { name: 'password', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }), 'At least 8 characters.'),
    state.status.setup_code_required ? field('Setup code', h('input', { name: 'setup_code', required: true }), 'The SETUP_CODE you set when you deployed.') : null,
    err, h('button', { type: 'submit' }, 'Create the owner account'));
    setView(card(h('h1', {}, 'Welcome to OpenRepair Reviews'), h('p', { class: 'muted' }, 'Ask every customer for a Google review after a repair, by text, email or a QR code at the counter. First, create the owner account.'), form));
  }
  function showLogin() {
    menu.hidden = true; drawSupplies();
    const err = errorBox();
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      try { state.me = await api('POST', '/login', formData(form)); await afterLogin(); } catch (x) { showError(err, x); }
    } } },
    field('Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username' })),
    field('Password', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' })),
    err, h('button', { type: 'submit' }, 'Sign in'));
    setView(card(h('h1', {}, state.status?.shop_name || 'Sign in'), form));
  }

  // ---------- router

  const ROUTES = [
    [/^#?\/?$/, showDashboard], [/^#\/new$/, showNew], [/^#\/requests$/, showRequests], [/^#\/requests\/(\d+)$/, showRequest],
    [/^#\/customers$/, showCustomers], [/^#\/customers\/(\d+)$/, showCustomer], [/^#\/cards$/, showCards], [/^#\/cards\/(\d+)$/, showCard],
    [/^#\/reviews$/, showReviews], [/^#\/templates$/, showTemplates], [/^#\/settings$/, showSettings],
  ];
  function route() {
    if (!state.me) return;
    const hash = location.hash || '#/';
    const path = hash.split('?')[0];
    for (const a of menu.querySelectorAll('a')) a.classList.toggle('active', a.getAttribute('href') === path || (path.startsWith(a.getAttribute('href')) && a.getAttribute('href') !== '#/'));
    for (const [re, fn] of ROUTES) {
      const m = path.match(re);
      if (m) { Promise.resolve(fn(...m.slice(1))).catch((e) => setView(card(h('h1', {}, 'Something went wrong'), h('p', { class: 'error' }, e.message)))); return; }
    }
    setView(card(h('h1', {}, 'Page not found')));
  }
  window.addEventListener('hashchange', route);
  const query = () => new URLSearchParams((location.hash.split('?')[1]) || '');

  // ---------- dashboard

  async function showDashboard() {
    const d = await api('GET', '/dashboard?days=30');
    const tiles = h('div', { class: 'tiles' },
      tile('Requests', d.requests.created, 'last 30 days'),
      tile('Sent', d.requests.sent, 'by text or email'),
      tile('Opened the link', d.requests.clicked, `${d.requests.click_rate}% of sent`),
      tile('Ready to send', d.ready_to_send, 'from your phone', d.ready_to_send ? '#/requests?status=ready' : null),
      tile('Counter card scans', d.card_scans.reduce((a, c) => a + c.scans, 0), 'last 30 days', '#/cards'));
    const todo = [];
    if (!d.setup.review_link) todo.push(h('li', {}, h('a', { href: '#/settings' }, 'Add your Google review link'), ' so the links know where to go.'));
    if (d.setup.sending.sms === 'device' && d.setup.sending.email === 'device') todo.push(h('li', {}, 'Messages go out from your own phone (free). To send them automatically, add your own Twilio or Resend keys. ', h('a', { href: '#/settings' }, 'How')));
    if (!d.card_scans.length) todo.push(h('li', {}, h('a', { href: '#/cards' }, 'Print a counter card'), ' with your QR code.'));
    if (d.failed) todo.push(h('li', {}, h('a', { href: '#/requests?status=failed' }, `${d.failed} request${d.failed > 1 ? 's' : ''} failed`), ' to send. Check and retry.'));
    if (d.reviews_to_answer) todo.push(h('li', {}, h('a', { href: '#/reviews' }, `${d.reviews_to_answer} review${d.reviews_to_answer > 1 ? 's' : ''}`), ' waiting for a reply.'));
    const rating = d.ratings[0];
    const staff = d.by_staff.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Staff'), h('th', {}, 'Requests'), h('th', {}, 'Sent'), h('th', {}, 'Opened'))),
      h('tbody', {}, d.by_staff.map((r) => h('tr', {}, h('td', {}, r.staff), h('td', {}, r.created), h('td', {}, r.sent), h('td', {}, r.clicked))))) : h('p', { class: 'muted' }, 'No requests yet.');
    const chart = d.per_day.length ? bars(d.per_day) : null;
    setView(
      h('div', { class: 'head' }, h('h1', {}, 'Dashboard'), h('a', { class: 'button', href: '#/new' }, 'New review request')),
      todo.length ? card(h('h2', {}, 'To do'), h('ul', {}, todo)) : null,
      tiles,
      chart ? card(h('h2', {}, 'Requests and link opens per day'), chart) : null,
      h('div', { class: 'two' },
        card(h('h2', {}, 'Google rating'), rating ? h('p', { class: 'big' }, `${rating.rating} `, h('span', { class: 'muted' }, `from ${rating.review_count} reviews, ${rating.day}`)) : h('p', { class: 'muted' }, 'Write down your rating and review count from Google now and then to see the trend.'), h('a', { href: '#/reviews' }, 'Record it')),
        card(h('h2', {}, 'By staff member'), staff)));
  }
  function tile(label, value, sub, href) {
    const inner = [h('span', { class: 'tile-value' }, String(value)), h('span', { class: 'tile-label' }, label), h('small', { class: 'muted' }, sub)];
    return href ? h('a', { class: 'tile', href }, ...inner) : h('div', { class: 'tile' }, ...inner);
  }
  function bars(rows) {
    const max = Math.max(1, ...rows.map((r) => r.created));
    return h('div', { class: 'bars', role: 'img', 'aria-label': 'Requests per day' }, rows.slice(-30).map((r) => h('div', { class: 'bar', title: `${r.day}: ${r.created} requests, ${r.clicked} opened` },
      h('span', { class: 'b-all', style: `height:${(r.created / max) * 100}%` }), h('span', { class: 'b-click', style: `height:${(r.clicked / max) * 100}%` }))));
  }

  // ---------- new request

  async function showNew() {
    const s = state.settings || (state.settings = await api('GET', '/settings'));
    const err = errorBox();
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      const body = formData(form);
      body.send_now = body.when === 'now'; delete body.when;
      try { const r = await api('POST', '/requests', body); location.hash = `#/requests/${r.id}`; } catch (x) { showError(err, x); }
    } } },
    field('Customer name', h('input', { name: 'name', required: true, maxlength: 100, autocomplete: 'off' })),
    h('div', { class: 'two' },
      field('Mobile phone', h('input', { name: 'phone', type: 'tel', autocomplete: 'off' })),
      field('Email', h('input', { name: 'email', type: 'email', autocomplete: 'off' }))),
    h('fieldset', {}, h('legend', {}, 'The customer agreed to get'),
      check('A text about this repair', h('input', { type: 'checkbox', name: 'consent_sms' })),
      check('An email about this repair', h('input', { type: 'checkbox', name: 'consent_email' })),
      h('small', { class: 'muted' }, 'Ask at the counter. Automatic messages only go to customers who agreed. Without it you can still send one message yourself from the shop phone.')),
    h('div', { class: 'two' },
      field('Ticket or invoice number', h('input', { name: 'ticket_ref', maxlength: 60 })),
      field('Device', h('input', { name: 'device', maxlength: 100, placeholder: 'For example iPhone 13' }))),
    field('Staff member', h('input', { name: 'staff', maxlength: 60, value: state.me.name || '' })),
    h('fieldset', {}, h('legend', {}, 'When'),
      check(`Later, after ${s.send_delay_hours} hours, inside sending hours (${s.quiet_start} to ${s.quiet_end})`, h('input', { type: 'radio', name: 'when', value: 'later', checked: true })),
      check('Now (the customer is at the counter)', h('input', { type: 'radio', name: 'when', value: 'now' }))),
    err, h('button', { type: 'submit' }, 'Create the request'));
    setView(h('div', { class: 'head' }, h('h1', {}, 'New review request')), card(form),
      card(h('h2', {}, 'Or let it happen by itself'), h('p', { class: 'muted' }, 'OpenRepairPOS, a CSV file, the API or any system that can call a webhook can start requests too. See Settings, Connections.')));
  }

  // ---------- requests

  async function showRequests() {
    const qs = query();
    const status = qs.get('status') || '';
    const term = qs.get('q') || '';
    const rows = await api('GET', `/requests?limit=100${status ? `&status=${encodeURIComponent(status)}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`);
    const tabs = [['', 'All'], ['ready', 'Ready to send'], ['waiting', 'Waiting'], ['sent', 'Sent'], ['clicked', 'Opened'], ['failed', 'Failed'], ['stopped', 'Stopped'], ['done', 'Done']];
    const search = h('form', { class: 'row', on: { submit: (e) => { e.preventDefault(); location.hash = `#/requests?${new URLSearchParams({ status, q: e.target.q.value }).toString()}`; } } },
      h('input', { name: 'q', value: term, placeholder: 'Search name, phone, ticket or device', 'aria-label': 'Search' }), h('button', { type: 'submit' }, 'Search'));
    const list = rows.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'), h('th', {}, 'Status'), h('th', {}, 'Device'), h('th', {}, 'Created'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: 'link', on: { click: () => { location.hash = `#/requests/${r.id}`; } } },
        h('td', {}, h('a', { href: `#/requests/${r.id}` }, r.customer_name), h('small', { class: 'muted block' }, r.customer_phone || r.customer_email || '')),
        h('td', {}, badge(r.status), r.stopped_reason && r.status === 'stopped' ? h('small', { class: 'muted block' }, REASON_TEXT[r.stopped_reason] || r.stopped_reason) : null),
        h('td', {}, r.device || ''), h('td', {}, when(r.created_at))))))
      : h('p', { class: 'muted' }, status === 'ready' ? 'Nothing to send right now.' : 'No requests here yet.');
    setView(h('div', { class: 'head' }, h('h1', {}, 'Requests'), h('a', { class: 'button', href: '#/new' }, 'New request')),
      h('nav', { class: 'tabs' }, tabs.map(([v, label]) => h('a', { href: `#/requests${v ? `?status=${v}` : ''}`, class: v === status ? 'active' : null }, label))),
      search, card(list));
  }

  const isIOS = () => /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;

  async function showRequest(id) {
    const r = await api('GET', `/requests/${id}`);
    const err = errorBox();
    const act = (path, body) => async () => { try { await api('POST', `/requests/${id}/${path}`, body); showRequest(id); } catch (x) { showError(err, x); } };
    const c = r.customer || {};
    const parts = [];
    parts.push(h('div', { class: 'head' }, h('h1', {}, c.name || 'Request'), badge(r.status)));
    const info = h('dl', { class: 'facts' },
      h('dt', {}, 'Phone'), h('dd', {}, c.phone || 'None', c.phone ? ` (${c.consent_sms ? 'agreed to texts' : 'no text consent'})` : ''),
      h('dt', {}, 'Email'), h('dd', {}, c.email || 'None', c.email ? ` (${c.consent_email ? 'agreed to email' : 'no email consent'})` : ''),
      h('dt', {}, 'Ticket'), h('dd', {}, r.ticket_ref || 'None'),
      h('dt', {}, 'Device'), h('dd', {}, r.device || 'None'),
      h('dt', {}, 'Staff'), h('dd', {}, r.staff || 'Not set'),
      h('dt', {}, 'Source'), h('dd', {}, r.source),
      h('dt', {}, 'Created'), h('dd', {}, when(r.created_at)),
      r.next_send_at ? [h('dt', {}, 'Next message'), h('dd', {}, when(r.next_send_at))] : null,
      r.clicked_at ? [h('dt', {}, 'Opened the link'), h('dd', {}, when(r.clicked_at))] : null,
      r.status === 'stopped' ? [h('dt', {}, 'Stopped'), h('dd', {}, REASON_TEXT[r.stopped_reason] || r.stopped_reason || '')] : null,
      r.status === 'failed' ? [h('dt', {}, 'Error'), h('dd', { class: 'error' }, r.stopped_reason || '')] : null);
    parts.push(card(info, h('p', {}, h('a', { href: `#/customers/${c.id}` }, 'Customer details'))));
    if (r.device) parts.push(requestDeviceParts(r.device));

    if (r.compose && ['ready', 'waiting', 'failed', 'sent'].includes(r.status)) {
      const links = await api('GET', `/requests/${id}/device-links`);
      const send = [];
      if (r.compose.sms) {
        send.push(h('div', { class: 'msg' }, h('h3', {}, 'Text message'), h('p', { class: 'pre' }, r.compose.sms.body),
          h('div', { class: 'row' },
            h('a', { class: 'button', href: isIOS() ? links.sms_ios : links.sms_android, on: { click: () => setTimeout(act('sent-on-device', { channel: 'sms' }), 800) } }, 'Text from this phone'),
            h('a', { class: 'button ghost', href: links.whatsapp, target: '_blank', rel: 'noopener', on: { click: () => setTimeout(act('sent-on-device', { channel: 'whatsapp' }), 800) } }, 'WhatsApp'),
            h('button', { type: 'button', class: 'ghost', on: { click: (e) => copy(r.compose.sms.body, e.target) } }, 'Copy'))));
      }
      if (r.compose.email) {
        send.push(h('div', { class: 'msg' }, h('h3', {}, 'Email'), h('p', {}, h('b', {}, r.compose.email.subject)), h('p', { class: 'pre' }, r.compose.email.body),
          h('div', { class: 'row' },
            h('a', { class: 'button', href: links.email, on: { click: () => setTimeout(act('sent-on-device', { channel: 'email' }), 800) } }, 'Email from this device'),
            h('button', { type: 'button', class: 'ghost', on: { click: (e) => copy(r.compose.email.body, e.target) } }, 'Copy'))));
      }
      if (send.length) {
        parts.push(card(h('h2', {}, r.step ? 'Reminder' : 'Message'),
          h('p', { class: 'muted' }, r.status === 'waiting' ? 'This goes out by itself at the time above if the customer agreed and a provider is set up. You can also send it yourself now.' : 'Send it from the shop phone or computer. The app records it when you tap a button.'),
          ...send, h('p', {}, 'Customer link: ', h('code', {}, r.link))));
      }
    }
    parts.push(h('div', { class: 'row actions' },
      ['failed', 'stopped'].includes(r.status) ? h('button', { type: 'button', on: { click: act('retry') } }, 'Try again') : null,
      ['waiting', 'ready', 'sent', 'failed'].includes(r.status) ? h('button', { type: 'button', class: 'ghost', on: { click: act('stop') } }, 'Stop this request') : null,
      r.status !== 'done' ? h('button', { type: 'button', class: 'ghost', on: { click: act('done') } }, 'Mark done') : null,
      !c.opted_out_at ? h('button', { type: 'button', class: 'danger', on: { click: async () => {
        if (!window.confirm('Opt this customer out? They will never get another review message from this shop.')) return;
        try { await api('POST', `/customers/${c.id}/opt-out`); showRequest(id); } catch (x) { showError(err, x); }
      } } }, 'Customer asked to stop') : null), err);
    if (r.messages.length) {
      parts.push(card(h('h2', {}, 'Messages'), h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'How'), h('th', {}, 'To'), h('th', {}, 'Result'))),
        h('tbody', {}, r.messages.map((m) => h('tr', {}, h('td', {}, when(m.at)), h('td', {}, `${m.channel} by ${m.provider === 'device' ? 'shop phone' : m.provider}`), h('td', {}, m.recipient),
          h('td', {}, m.status === 'failed' ? h('span', { class: 'error' }, m.error || 'failed') : m.status === 'opened_on_device' ? 'opened on device' : 'sent')))))));
    }
    setView(...parts);
  }

  // ---------- customers

  async function showCustomers() {
    const term = query().get('q') || '';
    const rows = await api('GET', `/customers?limit=200${term ? `&q=${encodeURIComponent(term)}` : ''}`);
    const search = h('form', { class: 'row', on: { submit: (e) => { e.preventDefault(); location.hash = `#/customers?q=${encodeURIComponent(e.target.q.value)}`; } } },
      h('input', { name: 'q', value: term, placeholder: 'Search name, phone or email', 'aria-label': 'Search' }), h('button', { type: 'submit' }, 'Search'));
    const list = rows.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Phone'), h('th', {}, 'Email'), h('th', {}, 'Messages'))),
      h('tbody', {}, rows.map((c) => h('tr', { class: 'link', on: { click: () => { location.hash = `#/customers/${c.id}`; } } },
        h('td', {}, h('a', { href: `#/customers/${c.id}` }, c.name)), h('td', {}, c.phone || ''), h('td', {}, c.email || ''),
        h('td', {}, c.suppressed || c.opted_out_at ? h('span', { class: 'badge s-stopped' }, 'Opted out') : [c.consent_sms ? 'texts ' : '', c.consent_email ? 'email' : ''].join('') || 'ask first')))))
      : h('p', { class: 'muted' }, 'No customers yet.');
    setView(h('div', { class: 'head' }, h('h1', {}, 'Customers')), search, card(list), await suppressionCard());
  }
  async function suppressionCard() {
    const rows = await api('GET', '/suppressions');
    const err = errorBox();
    const form = h('form', { class: 'row', on: { submit: async (e) => {
      e.preventDefault();
      try { await api('POST', '/suppressions', formData(form)); showCustomers(); } catch (x) { showError(err, x); }
    } } }, h('input', { name: 'phone', placeholder: 'Phone', 'aria-label': 'Phone' }), h('input', { name: 'email', placeholder: 'or email', 'aria-label': 'Email' }), h('button', { type: 'submit' }, 'Add'));
    return card(h('h2', {}, 'Do not contact list'), h('p', { class: 'muted' }, 'Numbers and emails here never get a review message again, even if the customer is deleted.'), form, err,
      rows.length ? h('table', {}, h('tbody', {}, rows.map((s) => h('tr', {}, h('td', {}, s.phone || s.email), h('td', {}, s.reason.replace('_', ' ')), h('td', {}, when(s.at)),
        h('td', {}, can('admin') ? h('button', { type: 'button', class: 'ghost small', on: { click: async () => {
          if (!window.confirm('Remove from the do not contact list? Only do this if the customer asked to hear from you again.')) return;
          await api('DELETE', `/suppressions/${s.id}`); showCustomers();
        } } }, 'Remove') : null))))) : h('p', { class: 'muted' }, 'Nobody yet.'));
  }
  async function showCustomer(id) {
    const c = await api('GET', `/customers/${id}`);
    const err = errorBox(); const ok = okBox();
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      try { await api('PUT', `/customers/${id}`, formData(form)); ok.textContent = 'Saved.'; } catch (x) { showError(err, x); }
    } } },
    field('Name', h('input', { name: 'name', value: c.name, required: true })),
    h('div', { class: 'two' }, field('Phone', h('input', { name: 'phone', value: c.phone || '' })), field('Email', h('input', { name: 'email', value: c.email || '' }))),
    check('Agreed to texts', h('input', { type: 'checkbox', name: 'consent_sms', checked: c.consent_sms })),
    check('Agreed to email', h('input', { type: 'checkbox', name: 'consent_email', checked: c.consent_email })),
    c.consent_at ? h('small', { class: 'muted' }, `Consent recorded ${when(c.consent_at)} (${c.consent_source || 'unknown'})`) : null,
    err, ok, h('button', { type: 'submit' }, 'Save'));
    setView(h('div', { class: 'head' }, h('h1', {}, c.name), c.suppressed || c.opted_out_at ? h('span', { class: 'badge s-stopped' }, 'Opted out') : null),
      card(form),
      card(h('h2', {}, 'Requests'), c.requests.length ? h('ul', {}, c.requests.map((r) => h('li', {}, h('a', { href: `#/requests/${r.id}` }, when(r.created_at)), ' ', badge(r.status), r.device ? ` ${r.device}` : ''))) : h('p', { class: 'muted' }, 'None.')),
      can('manager') ? h('p', {}, h('button', { type: 'button', class: 'danger', on: { click: async () => {
        if (!window.confirm('Delete this customer and their requests? An opted out number stays on the do not contact list.')) return;
        try { await api('DELETE', `/customers/${id}`); location.hash = '#/customers'; } catch (x) { showError(err, x); }
      } } }, 'Delete customer')) : null);
  }

  // ---------- counter cards

  async function showCards() {
    const rows = await api('GET', '/cards');
    const err = errorBox();
    const add = can('manager') ? h('button', { type: 'button', on: { click: async () => {
      try { const c = await api('POST', '/cards', { name: `Counter card ${rows.length + 1}` }); location.hash = `#/cards/${c.id}`; } catch (x) { showError(err, x); }
    } } }, 'New card') : null;
    setView(h('div', { class: 'head' }, h('h1', {}, 'Counter cards'), add), err,
      h('p', { class: 'muted' }, 'Print a card with your QR code for the counter, the bench or the bag. Each card counts its own scans. Every scan goes to the same Google review page.'),
      rows.length ? h('div', { class: 'grid' }, rows.map((c) => h('a', { class: 'tile', href: `#/cards/${c.id}` }, h('span', { class: 'tile-value' }, String(c.scans)), h('span', { class: 'tile-label' }, c.name), h('small', { class: 'muted' }, `scans, ${c.layout}`))))
        : card(h('p', {}, 'No cards yet.'), add),
      cardsScreenParts());
  }
  async function showCard(id) {
    const c = await api('GET', `/cards/${id}`);
    const s = state.settings || (state.settings = await api('GET', '/settings'));
    const err = errorBox(); const ok = okBox();
    const preview = h('div', { class: `print-card layout-${c.layout}` });
    function draw(d) {
      const qr = window.QR ? window.QR.encode(c.link, { level: 'M' }) : null;
      const svg = qr ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${qr.size + 8} ${qr.size + 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="${window.QR.pathData(qr.modules, 4)}"/></svg>` : '';
      const img = h('img', { alt: 'QR code', class: 'qr', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
      preview.className = `print-card layout-${d.layout}`;
      preview.replaceChildren(h('p', { class: 'pc-shop' }, s.shop_name || ''), h('h2', { class: 'pc-head' }, d.headline), img, h('p', { class: 'pc-sub' }, d.subline), h('p', { class: 'pc-g' }, 'Google review'));
    }
    const form = h('form', { class: 'stack', on: {
      input: () => draw(formData(form)),
      submit: async (e) => { e.preventDefault(); try { await api('PUT', `/cards/${id}`, formData(form)); ok.textContent = 'Saved.'; } catch (x) { showError(err, x); } },
    } },
    field('Card name (only you see it)', h('input', { name: 'name', value: c.name })),
    field('Headline', h('input', { name: 'headline', value: c.headline, maxlength: 80 })),
    field('Small text', h('input', { name: 'subline', value: c.subline, maxlength: 140 })),
    field('Layout', h('select', { name: 'layout' }, ['tent', 'sticker', 'receipt'].map((l) => h('option', { value: l, selected: l === c.layout }, { tent: 'Table tent (folds in half)', sticker: 'Square sticker', receipt: 'Receipt strip' }[l])))),
    err, ok, can('manager') ? h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Save'), h('button', { type: 'button', class: 'ghost', on: { click: () => window.print() } }, 'Print')) : h('button', { type: 'button', on: { click: () => window.print() } }, 'Print'));
    draw(c);
    setView(h('div', { class: 'head no-print' }, h('h1', {}, c.name), h('span', { class: 'muted' }, `${c.scans} scans`)),
      h('div', { class: 'two' }, card(form, h('p', { class: 'muted' }, 'Rules: ask everyone the same way, and never offer anything for a review or ask for a rating.'), h('p', {}, 'Card link: ', h('code', {}, c.link)), s.review_url ? null : h('p', { class: 'error' }, 'Add your Google review link in Settings before you print.')), h('div', { class: 'preview' }, preview)),
      cardsScreenParts());
  }

  // ---------- reviews and replies

  async function showReviews() {
    const [rows, ratings] = await Promise.all([api('GET', '/reviews'), api('GET', '/ratings')]);
    const err = errorBox();
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      try { const r = await api('POST', '/reviews', formData(form)); await api('POST', `/reviews/${r.id}/draft`, {}); showReviews(); } catch (x) { showError(err, x); }
    } } },
    h('div', { class: 'two' },
      field('Stars', h('select', { name: 'rating', required: true }, [5, 4, 3, 2, 1].map((n) => h('option', { value: n }, `${n} star${n > 1 ? 's' : ''}`)))),
      field('Reviewer name', h('input', { name: 'author_name' }))),
    field('Review text', h('textarea', { name: 'body', rows: 3 })), err, h('button', { type: 'submit' }, 'Draft a reply'));
    const list = rows.map((r) => {
      const ta = h('textarea', { rows: 3 }); ta.value = r.reply_text || '';
      const e2 = errorBox();
      return card(h('p', {}, h('b', {}, `${r.rating} star${r.rating > 1 ? 's' : ''}`), ` from ${r.author_name || 'a customer'} `, h('span', { class: `badge r-${r.reply_status}` }, r.reply_status === 'posted' ? 'Answered' : r.reply_status === 'drafted' ? 'Draft ready' : 'No reply')),
        r.body ? h('blockquote', {}, r.body) : null, field('Reply', ta), e2,
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'ghost', on: { click: (e) => copy(ta.value, e.target) } }, 'Copy reply'),
          h('button', { type: 'button', class: 'ghost', on: { click: async () => { try { await api('PUT', `/reviews/${r.id}`, { reply_text: ta.value }); showReviews(); } catch (x) { showError(e2, x); } } } }, 'Save'),
          r.reply_status !== 'posted' ? h('button', { type: 'button', on: { click: async () => { try { await api('PUT', `/reviews/${r.id}`, { reply_text: ta.value, reply_status: 'posted' }); showReviews(); } catch (x) { showError(e2, x); } } } }, 'I posted it on Google') : null));
    });
    const rErr = errorBox();
    const rForm = h('form', { class: 'row', on: { submit: async (e) => {
      e.preventDefault();
      try { await api('POST', '/ratings', formData(rForm)); showReviews(); } catch (x) { showError(rErr, x); }
    } } }, h('input', { name: 'rating', type: 'number', step: '0.1', min: 1, max: 5, placeholder: 'Rating, for example 4.8', required: true, 'aria-label': 'Rating' }), h('input', { name: 'review_count', type: 'number', min: 0, placeholder: 'Number of reviews', required: true, 'aria-label': 'Number of reviews' }), h('button', { type: 'submit' }, 'Record'));
    setView(h('div', { class: 'head' }, h('h1', {}, 'Reviews and replies')),
      h('div', { class: 'two' },
        card(h('h2', {}, 'Reply to a review'), h('p', { class: 'muted' }, 'Paste a review from Google. The app drafts a reply from your reply templates. Edit it, copy it into Google, and mark it answered.'), form),
        card(h('h2', {}, 'Your Google rating'), h('p', { class: 'muted' }, 'Read your rating and review count off Google now and then. The dashboard shows the trend.'), can('manager') ? rForm : null, rErr,
          ratings.length ? h('table', {}, h('tbody', {}, ratings.slice(0, 12).map((x) => h('tr', {}, h('td', {}, x.day), h('td', {}, String(x.rating)), h('td', {}, `${x.review_count} reviews`))))) : null)),
      ...list);
  }

  // ---------- templates

  async function showTemplates() {
    const t = await api('GET', '/templates');
    const NAMES = { request_sms: 'Request by text', request_email: 'Request by email', reminder_sms: 'Reminder by text', reminder_email: 'Reminder by email', reply: 'Reply to a review' };
    const blocks = t.templates.map((x) => {
      const err = errorBox(); const ok = okBox();
      const form = h('form', { class: 'stack', on: { submit: async (e) => {
        e.preventDefault();
        try { await api('PUT', `/templates/${x.id}`, formData(form)); ok.textContent = 'Saved.'; } catch (y) { showError(err, y); }
      } } },
      field('Name', h('input', { name: 'name', value: x.name })),
      x.kind.endsWith('email') ? field('Subject', h('input', { name: 'subject', value: x.subject || '' })) : null,
      field('Text', (() => { const ta = h('textarea', { name: 'body', rows: x.kind.endsWith('sms') ? 3 : 7 }); ta.value = x.body; return ta; })()),
      x.kind === 'reply' ? h('div', { class: 'two' }, field('From stars', h('input', { name: 'rating_min', type: 'number', min: 1, max: 5, value: x.rating_min })), field('To stars', h('input', { name: 'rating_max', type: 'number', min: 1, max: 5, value: x.rating_max }))) : null,
      check('Active', h('input', { type: 'checkbox', name: 'active', checked: x.active })),
      err, ok, can('manager') ? h('button', { type: 'submit' }, 'Save') : null);
      return card(h('h2', {}, NAMES[x.kind] || x.kind), form);
    });
    const addErr = errorBox();
    setView(h('div', { class: 'head' }, h('h1', {}, 'Templates'),
      can('manager') ? h('button', { type: 'button', on: { click: async () => {
        try { await api('POST', '/templates', { kind: 'reply', name: 'New reply', body: 'Thank you, {reviewer_name}.', rating_min: 1, rating_max: 5 }); showTemplates(); } catch (x) { showError(addErr, x); }
      } } }, 'Add a reply template') : null), addErr,
    card(h('p', {}, h('b', {}, 'Rules: '), t.rules), h('p', { class: 'muted' }, `Placeholders: ${t.placeholders.map((p) => `{${p}}`).join(' ')}. Texts sent automatically end with "Reply STOP to opt out." and emails get an unsubscribe link.`)),
    ...blocks);
  }

  // ---------- settings

  async function showSettings() {
    const s = state.settings = await api('GET', '/settings');
    const err = errorBox(); const ok = okBox();
    const tzInput = h('input', { name: 'timezone', value: s.timezone, list: 'tzlist' });
    const tzList = h('datalist', { id: 'tzlist' }, (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []).map((z) => h('option', { value: z })));
    const form = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      const body = formData(form);
      body.pos_statuses = String(body.pos_statuses || '').split(',').map((x) => x.trim()).filter(Boolean);
      for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
      try { state.settings = await api('PUT', '/settings', body); ok.textContent = 'Saved.'; err.textContent = ''; } catch (x) { showError(err, x); ok.textContent = ''; }
    } } },
    h('h2', {}, 'Shop'),
    h('div', { class: 'two' }, field('Shop name', h('input', { name: 'shop_name', value: s.shop_name })), field('Shop phone', h('input', { name: 'shop_phone', value: s.shop_phone }))),
    field('Time zone', tzInput, 'Sending hours use this time zone.'), tzList,
    h('h2', {}, 'Google review link'),
    field('Review link', h('input', { name: 'review_url', value: s.review_url, placeholder: 'https://g.page/r/.../review' }),
      'In Google, open your Business Profile, choose Ask for reviews (or Share review form) and copy the link.'),
    s.review_url ? h('p', {}, h('a', { href: s.review_url, target: '_blank', rel: 'noopener' }, 'Test the link'), ' (it should open the review box for your shop)') : null,
    h('h2', {}, 'Timing'),
    h('div', { class: 'two' },
      field('Wait after the repair (hours)', h('input', { name: 'send_delay_hours', type: 'number', min: 0, max: 72, step: '0.5', value: s.send_delay_hours })),
      field('Do not ask again within (days)', h('input', { name: 'cooldown_days', type: 'number', min: 0, max: 730, value: s.cooldown_days }))),
    h('div', { class: 'two' },
      field('Send from', h('input', { name: 'quiet_start', type: 'time', value: s.quiet_start })),
      field('Send until', h('input', { name: 'quiet_end', type: 'time', value: s.quiet_end }))),
    h('div', { class: 'two' },
      field('Reminders', h('select', { name: 'reminder_count' }, [0, 1, 2].map((n) => h('option', { value: n, selected: n === s.reminder_count }, n ? `${n}` : 'None')))),
      field('Days before a reminder', h('input', { name: 'reminder_delay_days', type: 'number', min: 1, max: 30, value: s.reminder_delay_days }))),
    check('No reminder once the customer opened the link', h('input', { type: 'checkbox', name: 'stop_on_click', checked: s.stop_on_click })),
    field('When the customer agreed to both', h('select', { name: 'channel_order' }, h('option', { value: 'sms_first', selected: s.channel_order === 'sms_first' }, 'Text first'), h('option', { value: 'email_first', selected: s.channel_order === 'email_first' }, 'Email first'))),
    h('h2', {}, 'OpenRepairPOS'),
    field('Ticket statuses that start a request', h('input', { name: 'pos_statuses', value: s.pos_statuses.join(', ') }), 'Comma separated, for example Completed.'),
    check('Our intake form asks customers to agree to a review message', h('input', { type: 'checkbox', name: 'pos_consent', checked: s.pos_consent })),
    field('App address', h('input', { name: 'base_url', value: s.base_url }), 'Used in links inside messages. Set automatically on the first visit.'),
    err, ok, can('manager') ? h('button', { type: 'submit' }, 'Save settings') : h('p', { class: 'muted' }, 'Only a manager can change settings.'));

    const sending = s.sending;
    const sendCard = card(h('h2', {}, 'How messages go out'),
      h('ul', {},
        h('li', {}, 'Texts: ', h('b', {}, sending.sms === 'device' ? 'from the shop phone (free)' : `automatically through your ${sending.sms === 'twilio' ? 'Twilio account' : 'message webhook'}`)),
        h('li', {}, 'Email: ', h('b', {}, sending.email === 'device' ? 'from the shop email app (free)' : `automatically through your ${sending.email === 'resend' ? `Resend account (${sending.email_from})` : 'message webhook'}`))),
      h('p', { class: 'muted' }, 'To send automatically, add your own keys as secrets in Cloudflare (Workers, this app, Settings, Variables and secrets): TWILIO_SID, TWILIO_TOKEN and TWILIO_FROM for texts, RESEND_API_KEY and EMAIL_FROM for email, or MESSAGE_WEBHOOK_URL for any other provider. You pay those providers directly; this app costs nothing.'));
    const parts = [h('div', { class: 'head' }, h('h1', {}, 'Settings')), card(form), sendCard];
    if (can('manager')) parts.push(await connectionsCard());
    if (can('admin')) parts.push(await usersCard(), await keysCard(), await webhooksCard());
    setView(...parts);
  }

  async function connectionsCard() {
    const info = await api('GET', '/hooks');
    const err = errorBox(); const ok = okBox();
    const csvForm = h('form', { class: 'stack', on: { submit: async (e) => {
      e.preventDefault();
      const file = csvForm.file.files[0];
      if (!file) return showError(err, new Error('Choose a CSV file'));
      try {
        const res = await api('POST', '/import/csv', { csv: await file.text(), consent_sms: csvForm.consent_sms.checked, consent_email: csvForm.consent_email.checked, consent_source: 'csv import', create_requests: csvForm.create_requests.checked });
        ok.textContent = `Imported ${res.customers} customers, ${res.requests} requests${res.skipped.length ? `, skipped ${res.skipped.length} rows (first: row ${res.skipped[0].row}, ${res.skipped[0].error})` : ''}.`;
      } catch (x) { showError(err, x); }
    } } },
    h('input', { type: 'file', name: 'file', accept: '.csv,text/csv' }),
    check('Start a review request for each customer', h('input', { type: 'checkbox', name: 'create_requests', checked: true })),
    check('These customers agreed to texts', h('input', { type: 'checkbox', name: 'consent_sms' })),
    check('These customers agreed to email', h('input', { type: 'checkbox', name: 'consent_email' })),
    h('small', { class: 'muted' }, 'Columns: name, phone, email, ticket, device, staff. Only tick consent if each customer really agreed.'), err, ok,
    h('button', { type: 'submit' }, 'Import'));
    return card(h('h2', {}, 'Connections'),
      h('h3', {}, 'OpenRepairPOS'),
      h('p', {}, 'In OpenRepairPOS, Settings, Webhooks, add this URL for ticket.created and ticket.status_changed: ', h('code', {}, info.openrepairpos_url)),
      h('p', { class: info.openrepairpos_ready ? 'muted' : 'error' }, info.openrepairpos_ready ? 'WEBHOOK_SECRET is set. Use the same value in OpenRepairPOS.' : 'Set the same WEBHOOK_SECRET in both apps first.'),
      h('h3', {}, 'Any other system'),
      h('p', {}, 'Post JSON with name, phone, email, consent_sms, consent_email, ticket_ref and device to: ', h('code', {}, info.generic_url)),
      h('h3', {}, 'Twilio STOP replies'),
      h('p', {}, 'In Twilio, set the incoming message webhook of your number to: ', h('code', {}, info.twilio_url)),
      h('h3', {}, 'Import customers from a CSV file'), csvForm,
      h('h3', {}, 'Export'),
      h('p', {}, can('admin') ? h('a', { href: '/api/export.json', download: true }, 'Everything as one JSON file') : null, can('admin') ? ' · ' : null,
        ['customers', 'requests', 'messages', 'suppressions', 'reviews'].map((t, i) => [i ? ' · ' : '', h('a', { href: `/api/export/${t}.csv`, download: true }, `${t} CSV`)])));
  }

  async function usersCard() {
    const users = await api('GET', '/users');
    const err = errorBox();
    const form = h('form', { class: 'row wrap', on: { submit: async (e) => {
      e.preventDefault();
      try { await api('POST', '/users', formData(form)); showSettings(); } catch (x) { showError(err, x); }
    } } }, h('input', { name: 'name', placeholder: 'Name', required: true, 'aria-label': 'Name' }), h('input', { name: 'email', type: 'email', placeholder: 'Email', required: true, 'aria-label': 'Email' }),
    h('input', { name: 'password', type: 'password', placeholder: 'Password (8 or more)', required: true, minlength: 8, 'aria-label': 'Password' }),
    h('select', { name: 'role', 'aria-label': 'Role' }, ['tech', 'manager', 'admin'].map((r) => h('option', { value: r }, r))), h('button', { type: 'submit' }, 'Add'));
    return card(h('h2', {}, 'Staff'), h('table', {}, h('tbody', {}, users.map((u) => h('tr', {}, h('td', {}, u.name), h('td', {}, u.email), h('td', {}, u.role),
      h('td', {}, u.id === state.me.id ? 'you' : h('button', { type: 'button', class: 'ghost small', on: { click: async () => { try { await api('PUT', `/users/${u.id}`, { active: !u.active }); showSettings(); } catch (x) { showError(err, x); } } } }, u.active ? 'Turn off' : 'Turn on')))))), form, err);
  }
  async function keysCard() {
    const keys = await api('GET', '/api-keys');
    const err = errorBox(); const out = h('p', { class: 'ok' });
    const form = h('form', { class: 'row', on: { submit: async (e) => {
      e.preventDefault();
      try { const k = await api('POST', '/api-keys', formData(form)); out.textContent = `New key (shown once): ${k.key}`; } catch (x) { showError(err, x); }
    } } }, h('input', { name: 'name', placeholder: 'Key name', required: true, 'aria-label': 'Key name' }), check('Read only', h('input', { type: 'checkbox', name: 'read_only' })), h('button', { type: 'submit' }, 'Create key'));
    return card(h('h2', {}, 'API keys'), h('p', { class: 'muted' }, 'Send Authorization: Bearer KEY to /api. A key acts as a manager, or reads only.'), h('p', { class: 'muted' }, `MCP server for assistant apps: ${location.origin}/mcp with the same Authorization header. A read only key lets the assistant look but not change anything.`), form, out, err,
      keys.length ? h('table', {}, h('tbody', {}, keys.map((k) => h('tr', {}, h('td', {}, k.name), h('td', {}, `${k.prefix}...`), h('td', {}, k.revoked_at ? 'revoked' : k.read_only ? 'read only' : 'full'),
        h('td', {}, k.revoked_at ? null : h('button', { type: 'button', class: 'ghost small', on: { click: async () => { await api('DELETE', `/api-keys/${k.id}`); showSettings(); } } }, 'Revoke')))))) : null);
  }
  async function webhooksCard() {
    const w = await api('GET', '/webhooks');
    const err = errorBox();
    const form = h('form', { class: 'row', on: { submit: async (e) => {
      e.preventDefault();
      try { await api('POST', '/webhooks', { url: form.url.value, events: ['*'] }); showSettings(); } catch (x) { showError(err, x); }
    } } }, h('input', { name: 'url', type: 'url', placeholder: 'https://', required: true, 'aria-label': 'Webhook URL' }), h('button', { type: 'submit' }, 'Add webhook'));
    return card(h('h2', {}, 'Outbound webhooks'), h('p', { class: 'muted' }, `Events: ${w.events.join(', ')}. ${w.signed ? 'Signed with your WEBHOOK_SECRET.' : 'Set WEBHOOK_SECRET to sign them.'}`), form, err,
      w.webhooks.length ? h('table', {}, h('tbody', {}, w.webhooks.map((x) => h('tr', {}, h('td', {}, x.url), h('td', {}, x.events.join(', ')),
        h('td', {}, h('button', { type: 'button', class: 'ghost small', on: { click: async () => { await api('DELETE', `/webhooks/${x.id}`); showSettings(); } } }, 'Remove')))))) : null,
      w.webhooks.length ? h('button', { type: 'button', class: 'ghost', on: { click: async () => { await api('POST', '/webhooks/test'); } } }, 'Send a test event') : null);
  }

  start();
}());
