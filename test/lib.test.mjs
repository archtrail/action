import assert from 'node:assert/strict';
import { test } from 'node:test';
import { destinations, IMAGE_FILE, MARKER, sanitizeSvg, withoutImages } from '../scripts/lib.mjs';

test('sanitizeSvg keeps a plain SVG', () => {
  const svg = '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>';
  assert.equal(sanitizeSvg(svg), svg);
  assert.equal(sanitizeSvg(`<?xml version="1.0"?>\n${svg}`), `<?xml version="1.0"?>\n${svg}`);
});

test('sanitizeSvg removes scripts, handlers, external links and entities', () => {
  const svg = `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg onload="alert(1)">
<script>alert(2)</script><script href="x.js"/>
<a href="https://evil.example"><text onclick='go()'>hi</text></a>
<use xlink:href="#local"/><image href="data:image/png;base64,AAAA"/><image href="https://x/y.png"/>
</svg>`;
  const clean = sanitizeSvg(svg);
  assert.ok(clean);
  for (const bad of ['alert', 'onclick', 'evil.example', 'x.js', 'ENTITY', 'https://x/y.png']) {
    assert.ok(!clean.includes(bad), `still contains ${bad}`);
  }
  assert.ok(clean.includes('xlink:href="#local"'));
  assert.ok(clean.includes('data:image/png;base64,AAAA'));
});

test('sanitizeSvg removes embedded HTML, link animations and unquoted links', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><a><text>x</text></a>' +
    '<animate attributeName="href" values="javascript:alert(3)"/>' +
    '<set attributeName="xlink:href" to="javascript:alert(4)"></set>' +
    '<foreignObject><iframe src="https://evil.example"></iframe></foreignObject>' +
    '<image href=https://evil.example/t.png /><animate attributeName="opacity" values="0;1"/></svg>';
  const clean = sanitizeSvg(svg);
  assert.doesNotMatch(clean, /javascript|foreignObject|iframe|evil\.example/i);
  assert.match(clean, /attributeName="opacity"/);
});

test('sanitizeSvg refuses what is not an SVG', () => {
  assert.equal(sanitizeSvg('<html><svg></svg></html>'), undefined);
  assert.equal(sanitizeSvg('hello'), undefined);
});

test('IMAGE_FILE accepts only the names the diff step writes', () => {
  assert.ok(IMAGE_FILE.test('payments-checkout.before.svg'));
  assert.ok(IMAGE_FILE.test('a.after.svg'));
  for (const name of ['../a.after.svg', 'a.svg', 'a.after.svg.html', 'a b.after.svg', '.git']) {
    assert.ok(!IMAGE_FILE.test(name), name);
  }
});

test('withoutImages drops image tables and adds a note before the footer', () => {
  const body = [
    `${MARKER}\n### Architecture changes`,
    '**Shop** · `shop.mmd` · modified',
    '- Added **Fraud**',
    '| Before | After |\n| --- | --- |\n| ![Before](u/a.before.svg) | ![After](u/a.after.svg) |',
    '<sub>footer</sub>',
  ].join('\n\n');
  const result = withoutImages(body);
  assert.ok(!result.includes('![Before]'));
  assert.ok(result.endsWith('_Preview images were removed when the pull request was closed._\n\n<sub>footer</sub>'));
  assert.equal(withoutImages(result), result);
  assert.equal(withoutImages('not ours'), 'not ours');
});

test('destinations: the notify list, plus the webhook when its URL is set', () => {
  assert.deepEqual(destinations('', ''), []);
  assert.deepEqual(destinations('', 'https://hook'), ['webhook']);
  assert.deepEqual(destinations('Slack, jira\nteams', ''), ['slack', 'jira', 'teams']);
  assert.deepEqual(destinations('slack,webhook,slack', 'https://hook'), ['slack', 'webhook']);
  assert.throws(() => destinations('slack,email', ''), /unknown connector "email"/);
});
