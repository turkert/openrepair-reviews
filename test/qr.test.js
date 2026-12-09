// The QR code writer: codes for card links read back correctly with an independent reader.
const test = require('node:test');
const assert = require('node:assert');
const QR = require('../public/qr.js');
const { read } = require('./qr-read');

test('card and request links read back exactly', () => {
  for (const text of ['https://reviews.example.com/c/Ab3dE', 'https://my-shop.workers.dev/r/2mdh3Yr3wbwr', 'https://g.page/r/CQx1yZ_abcdefg/review']) {
    for (const level of ['L', 'M', 'Q', 'H']) assert.equal(read(QR.encode(text, { level }).modules), text, `${text} ${level}`);
  }
  assert.match(QR.toSvg('https://example.com/c/x'), /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
});
