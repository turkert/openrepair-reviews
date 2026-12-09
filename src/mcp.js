// MCP server (Model Context Protocol, Streamable HTTP transport) at POST /mcp.
// An assistant app the shop uses (any MCP client) can read the numbers, start review requests and draft replies.
// Each tool is a thin wrapper around one REST API route and goes through handleApi with the
// caller's own API key, so roles, read only keys, checks and the audit log apply exactly as they
// do for the REST API. Stateless: no session is kept between calls, and nothing is sent anywhere.
const A = require('./auth');
const { handleApi } = require('./api');
const { VERSION } = require('./version');

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = 'Tools for the OpenRepair Reviews app of one repair shop. Every customer gets the same Google review link; '
  + 'never ask for a certain rating, never offer a reward for a review and never write reviews for customers. '
  + 'Only start a request for a customer who was actually served, and only mark consent the customer really gave.';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const ID = { id: int('Id of the record', { minimum: 1 }) };
const qs = (args, keys) => {
  const p = new URLSearchParams();
  for (const k of keys) if (args[k] !== undefined && args[k] !== null && args[k] !== '') p.set(k, String(args[k]));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const pick = (args, keys) => Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
const idOf = (args) => {
  const n = Number(args.id);
  if (!Number.isInteger(n) || n < 1) throw new ToolError('id must be a whole number above 0');
  return n;
};
class ToolError extends Error {}

// Each tool: input schema, whether it only reads, and the REST call it makes.
const TOOLS = [
  {
    name: 'get_dashboard', title: 'Dashboard numbers', read: true,
    description: 'Requests created, sent and opened, card scans, results per staff member, Google rating history and reviews waiting for a reply.',
    input: { days: int('How many days back to count (1 to 365, default 30)', { minimum: 1, maximum: 365 }) },
    call: (a) => ['GET', `/dashboard${qs(a, ['days'])}`],
  },
  {
    name: 'list_requests', title: 'List review requests', read: true,
    description: 'Newest review requests first, with the customer name and contact details.',
    input: {
      status: str('Only these statuses, comma separated: waiting, ready, sent, clicked, done, stopped, failed'),
      q: str('Search name, phone, email, ticket or device'),
      limit: int('Most rows to return (1 to 200, default 50)', { minimum: 1, maximum: 200 }),
    },
    call: (a) => ['GET', `/requests${qs(a, ['status', 'q', 'limit'])}`],
  },
  {
    name: 'get_request', title: 'Get one review request', read: true,
    description: 'One request with its messages, link opens and the message ready to send.',
    input: ID, required: ['id'],
    call: (a) => ['GET', `/requests/${idOf(a)}`],
  },
  {
    name: 'create_request', title: 'Start a review request',
    description: 'Start a review request for a customer the shop has served. The same checks as the staff app apply: do not contact list, opt-out, cooldown and consent per channel. Without consent or a sending provider the request waits on the Ready to send list.',
    input: {
      name: str('Customer name'),
      phone: str('Mobile number'),
      email: str('Email address'),
      consent_sms: bool('The customer agreed to get this message by text'),
      consent_email: bool('The customer agreed to get this message by email'),
      device: str('Repaired device, for example iPhone 13'),
      ticket_ref: str('Ticket or invoice number'),
      staff: str('Staff member who did the repair'),
      send_now: bool('Customer is at the counter: skip the send delay and sending hours'),
    },
    required: ['name'],
    call: (a) => ['POST', '/requests', pick(a, ['name', 'phone', 'email', 'consent_sms', 'consent_email', 'device', 'ticket_ref', 'staff', 'send_now'])],
  },
  {
    name: 'stop_request', title: 'Stop a review request',
    description: 'Stop a request so no more messages or reminders go out for it.',
    input: ID, required: ['id'],
    call: (a) => ['POST', `/requests/${idOf(a)}/stop`, {}],
  },
  {
    name: 'list_customers', title: 'List customers', read: true,
    description: 'Customers with consent per channel and whether they are on the do not contact list.',
    input: { q: str('Search name, phone or email'), limit: int('Most rows to return (1 to 500, default 100)', { minimum: 1, maximum: 500 }) },
    call: (a) => ['GET', `/customers${qs(a, ['q', 'limit'])}`],
  },
  {
    name: 'add_to_do_not_contact', title: 'Add to the do not contact list',
    description: 'The customer asked not to be contacted. Open requests stop and this phone or email gets no more review messages.',
    input: { phone: str('Phone number to block'), email: str('Email address to block') },
    call: (a) => {
      if (!a.phone && !a.email) throw new ToolError('Give a phone number or an email address');
      return ['POST', '/suppressions', pick(a, ['phone', 'email'])];
    },
  },
  {
    name: 'list_reviews', title: 'List reviews', read: true,
    description: 'Reviews the shop added for reply drafting, newest first.',
    input: { status: str('Reply status: none, drafted or posted', { enum: ['none', 'drafted', 'posted'] }) },
    call: (a) => ['GET', `/reviews${qs(a, ['status'])}`],
  },
  {
    name: 'add_review', title: 'Add a review',
    description: 'Copy in a review the shop received on Google (or elsewhere) so a reply can be drafted. Only real reviews written by customers.',
    input: {
      rating: int('Stars, 1 to 5', { minimum: 1, maximum: 5 }),
      author_name: str('Name shown on the review'),
      body: str('Review text'),
      source: str('Where it was posted (default google)'),
      review_time: str('When it was posted, as shown'),
    },
    required: ['rating'],
    call: (a) => ['POST', '/reviews', pick(a, ['rating', 'author_name', 'body', 'source', 'review_time'])],
  },
  {
    name: 'draft_review_reply', title: 'Draft a reply',
    description: 'Fill in the shop\'s reply template that matches the review\'s star rating. The shop reads and edits it before posting.',
    input: { ...ID, template_id: int('Use this reply template instead of the one picked by rating', { minimum: 1 }) },
    required: ['id'],
    call: (a) => ['POST', `/reviews/${idOf(a)}/draft`, pick(a, ['template_id'])],
  },
  {
    name: 'save_review_reply', title: 'Save a reply',
    description: 'Save edited reply text, or mark the reply as posted once the shop posted it on Google.',
    input: { ...ID, reply_text: str('Reply text'), reply_status: str('none, drafted or posted', { enum: ['none', 'drafted', 'posted'] }) },
    required: ['id'],
    call: (a) => ['PUT', `/reviews/${idOf(a)}`, pick(a, ['reply_text', 'reply_status'])],
  },
  {
    name: 'get_ratings', title: 'Google rating history', read: true,
    description: 'Google rating and review count by day, as recorded by the shop.',
    input: {},
    call: () => ['GET', '/ratings'],
  },
  {
    name: 'record_rating', title: 'Record the Google rating',
    description: 'Record the rating and review count shown on the shop\'s Google Business Profile today (or on a given day). Needs a manager key.',
    input: {
      rating: { type: 'number', description: 'Average rating, 1 to 5', minimum: 1, maximum: 5 },
      review_count: int('Number of reviews', { minimum: 0 }),
      day: str('Day as YYYY-MM-DD (default today)'),
    },
    required: ['rating', 'review_count'],
    call: (a) => ['POST', '/ratings', pick(a, ['rating', 'review_count', 'day'])],
  },
  {
    name: 'list_templates', title: 'List templates', read: true,
    description: 'Request, reminder and reply templates.',
    input: {},
    call: () => ['GET', '/templates'],
  },
  {
    name: 'list_cards', title: 'List counter cards', read: true,
    description: 'QR counter cards with their links.',
    input: {},
    call: () => ['GET', '/cards'],
  },
];

function toolList() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: { type: 'object', properties: t.input, ...(t.required ? { required: t.required } : {}), additionalProperties: false },
    annotations: { title: t.title, readOnlyHint: !!t.read, destructiveHint: false, openWorldHint: false },
  }));
}

function checkArgs(t, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolError('arguments must be an object');
  for (const k of Object.keys(args)) if (!(k in t.input)) throw new ToolError(`Unknown argument ${k}`);
  for (const k of t.required || []) if (args[k] === undefined || args[k] === null || args[k] === '') throw new ToolError(`${k} is required`);
  for (const [k, v] of Object.entries(args)) {
    const type = t.input[k].type;
    const ok = type === 'integer' ? Number.isInteger(v) : type === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === type;
    if (!ok) throw new ToolError(`${k} must be ${type === 'integer' ? 'a whole number' : `a ${type}`}`);
  }
}

const text = (s, isError = false) => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) });

async function callTool(params, ctx) {
  const t = TOOLS.find((x) => x.name === params?.name);
  if (!t) return { rpcError: { code: -32602, message: `Unknown tool: ${params?.name}` } };
  const args = params.arguments ?? {};
  let method; let path; let body;
  try { checkArgs(t, args); [method, path, body] = t.call(args); } catch (e) {
    if (e instanceof ToolError) return text(e.message, true);
    throw e;
  }
  const req = new Request(`${ctx.origin}/api${path}`, {
    method,
    headers: { Authorization: ctx.authorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await handleApi(req, path.split('?')[0], ctx.ip);
  const data = await res.json().catch(() => ({}));
  if (res.status >= 400) return text(data.error || `Request failed (${res.status})`, true);
  if (method !== 'GET') ctx.wrote = true;
  const structured = data && typeof data === 'object' && !Array.isArray(data) ? data : { items: data };
  return { ...text(JSON.stringify(data, null, 2)), structuredContent: structured };
}

async function rpc(msg, ctx) {
  const { method, params } = msg;
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'openrepair-reviews', title: 'OpenRepair Reviews', version: VERSION },
        instructions: INSTRUCTIONS,
      };
    }
    case 'ping': return {};
    case 'tools/list': return { tools: toolList() };
    case 'tools/call': return callTool(params, ctx);
    default: return { rpcError: { code: -32601, message: `Method not found: ${method}` } };
  }
}

const rpcJson = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const rpcFail = (id, code, message, status = 200) => rpcJson({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status);

// request: the incoming Request. Returns a Response. Only POST with an API key is accepted.
async function handleMcp(request, ip = '') {
  const url = new URL(request.url);
  if (request.method !== 'POST') {
    await request.arrayBuffer().catch(() => {});
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  // Browsers must not reach this from other sites (DNS rebinding); assistants send no Origin.
  const origin = request.headers.get('origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { host = ''; }
    if (host !== url.host) return rpcFail(null, -32000, 'Cross-site request blocked', 403);
  }
  const authorization = request.headers.get('authorization') || '';
  const key = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const who = key ? A.checkApiKey(key) : null;
  if (!who) {
    await request.arrayBuffer().catch(() => {});
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Send an API key from Team, API keys as Authorization: Bearer orr_...' } },
      { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="openrepair-reviews"' } });
  }
  const raw = await request.text();
  if (raw.length > 1e6) return rpcFail(null, -32600, 'Request too large', 413);
  let msg;
  try { msg = JSON.parse(raw); } catch { return rpcFail(null, -32700, 'Parse error', 400); }
  if (Array.isArray(msg)) return rpcFail(null, -32600, 'Send one message at a time', 400);
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // A response or notification with no method needs no answer.
    if (msg && msg.jsonrpc === '2.0' && msg.method === undefined && ('result' in msg || 'error' in msg)) return new Response(null, { status: 202 });
    return rpcFail(msg?.id, -32600, 'Invalid request', 400);
  }
  if (msg.id === undefined) return new Response(null, { status: 202 }); // notifications
  const ctx = { origin: url.origin, authorization: `Bearer ${key}`, ip, wrote: false };
  try {
    const out = await rpc(msg, ctx);
    const res = out && out.rpcError ? rpcFail(msg.id, out.rpcError.code, out.rpcError.message) : rpcJson({ jsonrpc: '2.0', id: msg.id, result: out });
    res.wrote = ctx.wrote;
    return res;
  } catch (e) {
    console.error('MCP error on', msg.method, e && e.message);
    return rpcFail(msg.id, -32603, 'Server error');
  }
}

module.exports = { handleMcp, TOOLS, toolList, PROTOCOLS };
