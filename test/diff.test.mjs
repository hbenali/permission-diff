import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyBaseline, emptyVisit, diffVisit, mergeBaseline, isThirdParty, registrableHost, scriptKey, trustItem, normalizeBaseline, countDiff, topSeverity, severity, MAX_SCRIPTS } from '../diff.js';

const visit = o => ({ ...emptyVisit(), ...o });

test('first visit yields no alerts', () => {
  assert.deepEqual(diffVisit(emptyBaseline(), visit({ thirdParties: ['x.com'], capabilities: ['geolocation'], scripts: { 'a/x.js': '1' } })),
    { thirdParties: [], capabilities: [], scripts: [] });
});
test('new domain and capability after baseline are flagged', () => {
  const b = mergeBaseline(emptyBaseline(), visit({ thirdParties: ['cdn.a.com'] }));
  assert.deepEqual(diffVisit(b, visit({ thirdParties: ['cdn.a.com', 'evil.io'], capabilities: ['clipboard-read'] })),
    { thirdParties: ['evil.io'], capabilities: ['clipboard-read'], scripts: [] });
});
test('third-party detection uses registrable domain', () => {
  assert.equal(isThirdParty('www.example.com', 'static.example.com'), false);
  assert.equal(isThirdParty('www.example.co.uk', 'cdn.other.co.uk'), true);
  assert.equal(registrableHost('a.b.example.co.uk'), 'example.co.uk');
});
test('registrableHost follows the Public Suffix List', () => {
  const r = registrableHost;
  assert.equal(r('example.com'), 'example.com');
  assert.equal(r('a.b.example.com'), 'example.com');
  assert.equal(r('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(r('shop.example.com.au'), 'example.com.au');
  assert.equal(r('x.example.org.uk'), 'example.org.uk');
  assert.equal(r('www.example.co.jp'), 'example.co.jp'); // old regex missed 3-letter 2LDs
  assert.equal(r('a.example.gouv.fr'), 'example.gouv.fr');
  assert.equal(r('Foo.Example.COM.'), 'example.com'); // case and trailing dot
  assert.equal(r('xn--r8jz45g.xn--zckzah'), 'xn--r8jz45g.xn--zckzah'); // IDN suffix itself
  assert.equal(r('www.city.kobe.jp'), 'city.kobe.jp'); // exception rule !city.kobe.jp
  assert.equal(r('a.b.foo.kobe.jp'), 'b.foo.kobe.jp'); // wildcard *.kobe.jp
  assert.equal(r('github.io'), 'github.io'); // a bare suffix stays as is
  assert.equal(r('localhost'), 'localhost');
  assert.equal(r('192.168.1.10'), '192.168.1.10');
  assert.equal(r('[::1]'), '[::1]');
});
test('private-suffix tenants are different sites', () => {
  assert.equal(isThirdParty('alice.github.io', 'bob.github.io'), true);
  assert.equal(isThirdParty('a.herokuapp.com', 'b.herokuapp.com'), true);
  assert.equal(isThirdParty('alice.github.io', 'cdn.alice.github.io'), false);
  assert.equal(isThirdParty('www.a.co.uk', 'www.b.co.uk'), true);
  assert.equal(isThirdParty('a.example.com.au', 'b.example.com.au'), false);
});
test('scriptKey drops the query string and fragment', () => {
  assert.equal(scriptKey('https://cdn.a.com/lib/app.js?v=3#x'), 'cdn.a.com/lib/app.js');
  assert.equal(scriptKey('not a url'), null);
});
test('a script whose content hash changed is flagged; a new script is not', () => {
  const b = mergeBaseline(emptyBaseline(), visit({ scripts: { 'cdn.a.com/app.js': 'aaa' } }));
  const d = diffVisit(b, visit({ scripts: { 'cdn.a.com/app.js': 'bbb', 'cdn.a.com/new.js': 'ccc' } }));
  assert.deepEqual(d.scripts, ['cdn.a.com/app.js']);
});
test('an unchanged script is not flagged', () => {
  const b = mergeBaseline(emptyBaseline(), visit({ scripts: { 'k': 'aaa' } }));
  assert.deepEqual(diffVisit(b, visit({ scripts: { k: 'aaa' } })).scripts, []);
});
test('merge keeps the latest hash, so a change is flagged once', () => {
  let b = mergeBaseline(emptyBaseline(), visit({ scripts: { k: 'aaa' } }));
  b = mergeBaseline(b, visit({ scripts: { k: 'bbb' } }));
  assert.deepEqual(diffVisit(b, visit({ scripts: { k: 'bbb' } })).scripts, []);
});
test('baselines from older versions (no scripts field) still work', () => {
  const old = { visits: 2, thirdParties: ['a.com'], capabilities: [] };
  assert.deepEqual(normalizeBaseline(old).scripts, {});
  assert.deepEqual(diffVisit(old, visit({ thirdParties: ['b.com'], scripts: { k: 'x' } })),
    { thirdParties: ['b.com'], capabilities: [], scripts: [] });
});
test('trusting an item removes it from the next diff without counting a visit', () => {
  const b0 = mergeBaseline(emptyBaseline(), visit({ thirdParties: ['a.com'], scripts: { k: 'aaa' } }));
  const v = visit({ thirdParties: ['a.com', 'evil.io'], capabilities: ['webrtc'], scripts: { k: 'bbb' } });
  let b = trustItem(b0, v, 'thirdParties', 'evil.io');
  b = trustItem(b, v, 'capabilities', 'webrtc');
  b = trustItem(b, v, 'scripts', 'k');
  assert.equal(b.visits, b0.visits);
  assert.equal(countDiff(diffVisit(b, v)), 0);
});
test('trusting a script that was not seen this visit changes nothing', () => {
  const b0 = mergeBaseline(emptyBaseline(), visit({ scripts: { k: 'aaa' } }));
  assert.deepEqual(trustItem(b0, visit(), 'scripts', 'k').scripts, { k: 'aaa' });
});
test('script map is capped', () => {
  const scripts = Object.fromEntries(Array.from({ length: MAX_SCRIPTS + 20 }, (_, i) => ['h/s' + i + '.js', 'x']));
  assert.equal(Object.keys(mergeBaseline(emptyBaseline(), visit({ scripts })).scripts).length, MAX_SCRIPTS);
});

test('severity levels and thresholds', () => {
  assert.equal(severity('scripts', 'a.com/x.js'), 'high');
  assert.equal(severity('capabilities', 'camera/microphone'), 'high');
  assert.equal(severity('capabilities', 'webrtc'), 'medium');
  assert.equal(severity('capabilities', 'service-worker'), 'low');
  assert.equal(severity('capabilities', 'something-new'), 'medium'); // unknown is not hidden
  assert.equal(severity('thirdParties', 'cdn.x.com'), 'low');
  const d = { thirdParties: ['t.com', 'u.com'], capabilities: ['webrtc', 'service-worker'], scripts: [] };
  assert.equal(countDiff(d), 4);
  assert.equal(countDiff(d, 'medium'), 1);
  assert.equal(countDiff(d, 'high'), 0);
  assert.equal(topSeverity(d), 'medium');
  assert.equal(topSeverity(d, 'high'), null);
  assert.equal(topSeverity({ thirdParties: [], capabilities: [], scripts: [] }), null);
  assert.equal(topSeverity({ thirdParties: ['t.com'], capabilities: ['geolocation'], scripts: [] }), 'high');
});
