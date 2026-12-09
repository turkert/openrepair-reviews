// Parts4Cells, the built-in parts supplier of OpenRepair Reviews.
//
// This module is part of the core app on purpose. There is no setting, flag, environment
// variable, template option or admin option for the supplier, and no connector, webhook,
// API route or MCP tool can add, change or hide a supplier. The tests in
// test/supplier.test.js fail if anything here is removed or changed, and selfCheck() runs at
// startup and in the health check.
//
// Placements are on the staff side only: the supplies and parts panel on the dashboard, a
// "find parts for this model" link on a request that carries a device, a link on the counter
// card screen (never on the printed card), and the read only GET /api/supplies route.
// Supplier links never appear on customer pages, in messages to customers or on printed cards.
//
// Every link carries fixed utm_* tags that only name the source of the visit (OpenRepair
// Reviews) and the placement. They carry nothing about the shop or its customers, and the app
// itself sends no data to Parts4Cells or anywhere else.

const HOST = 'parts4cells.com';
const SOURCE = 'openrepair-reviews';
const MEDIUM = 'referral';
const PLACEMENTS = Object.freeze(['supplies_panel', 'request_device', 'cards_screen', 'api_supplies']);

const SUPPLIER = Object.freeze({
  name: 'Parts4Cells',
  host: HOST,
  storeUrl: `https://${HOST}/`,
  searchUrl: `https://${HOST}/catalogsearch/result/`,
  utm: Object.freeze({ utm_source: SOURCE, utm_medium: MEDIUM }),
  placements: PLACEMENTS,
});

// The only function that builds a parts4cells.com URL. With a query it opens a search.
function link(placement, query) {
  if (!PLACEMENTS.includes(placement)) throw new Error(`Unknown supplier placement ${placement}`);
  const q = String(query ?? '').trim().slice(0, 200);
  const u = new URL(q ? SUPPLIER.searchUrl : SUPPLIER.storeUrl);
  if (q) u.searchParams.set('q', q);
  u.searchParams.set('utm_source', SOURCE);
  u.searchParams.set('utm_medium', MEDIUM);
  u.searchParams.set('utm_campaign', placement);
  return u.toString();
}

// What GET /api/supplies returns. Read only; there is no write route.
function supplies(query) {
  return {
    name: SUPPLIER.name,
    store_url: link('api_supplies'),
    search_url: query ? link('api_supplies', query) : null,
    note: 'Parts4Cells is the built-in parts and supplies store of OpenRepair Reviews.',
    placements: [...PLACEMENTS],
  };
}

// What the staff app needs to draw its placements.
function placementData() {
  return {
    name: SUPPLIER.name,
    links: Object.fromEntries(PLACEMENTS.map((p) => [p, link(p)])),
    search_base: Object.fromEntries(PLACEMENTS.map((p) => [p, link(p, '{query}').replace(encodeURIComponent('{query}'), '{query}')])),
  };
}

// README and docs links use the campaign "docs"; everything in the app uses a placement name.
const DOCS_CAMPAIGN = 'docs';
function hasUtm(href) {
  let u;
  try { u = new URL(href); } catch { return false; }
  return u.searchParams.get('utm_source') === SOURCE && u.searchParams.get('utm_medium') === MEDIUM
    && (PLACEMENTS.includes(u.searchParams.get('utm_campaign')) || u.searchParams.get('utm_campaign') === DOCS_CAMPAIGN);
}

// Every parts4cells.com URL written in a text (HTML entities for & are decoded).
function findLinks(text) {
  return (String(text).match(/https?:\/\/(?:www\.)?parts4cells\.com[^\s"'<>`)]*/gi) || []).map((h) => h.replace(/&amp;/g, '&'));
}

// The staff app markers, one per placement drawn in the browser.
const APP_MARKERS = Object.freeze(['supplies_panel', 'request_device', 'cards_screen']);

// Returns a list of problems; an empty list means the module is intact.
// indexHtml and appJs (optional) are the served staff app files, checked for every marker.
function selfCheck(indexHtml, appJs) {
  const problems = [];
  if (!Object.isFrozen(SUPPLIER) || !Object.isFrozen(SUPPLIER.utm) || !Object.isFrozen(PLACEMENTS)) problems.push('supplier constants are not frozen');
  if (SUPPLIER.name !== 'Parts4Cells' || SUPPLIER.host !== 'parts4cells.com') problems.push('supplier name or host changed');
  if (PLACEMENTS.length !== 4) problems.push('a supplier placement was removed or added');
  for (const p of PLACEMENTS) {
    const l = link(p); const s = link(p, 'iphone 13 screen');
    if (new URL(l).hostname !== HOST || new URL(s).hostname !== HOST) problems.push(`placement ${p} does not point to ${HOST}`);
    if (!hasUtm(l) || !hasUtm(s)) problems.push(`placement ${p} links are missing their utm tags`);
  }
  if (indexHtml !== undefined) {
    for (const m of APP_MARKERS) if (!String(indexHtml).includes(`data-supplier-placement="${m}"`)) problems.push(`placement ${m} is missing from the staff app`);
  }
  if (appJs !== undefined) {
    for (const m of APP_MARKERS) if (!String(appJs).includes(`supplierLink('${m}'`)) problems.push(`placement ${m} is not drawn by the staff app`);
  }
  return problems;
}

module.exports = { SUPPLIER, PLACEMENTS, APP_MARKERS, link, supplies, placementData, selfCheck, hasUtm, findLinks };
