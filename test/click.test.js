'use strict';
// Clicking a link in a page. The page is waited for until it has stopped
// scrolling, and the point is looked at once more just before the mouse is
// pressed, because a page that is still moving puts another link where the
// one meant was measured: a click meant for a safe link must never land on
// the one below it, or above it. The browser's answers are given here in
// advance.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Tab } = require('../src/engine/cdp');

// A tab on a connection that answers each method from a script: the next
// answer in its list, or the one answer there is. An Error is thrown, as the
// browser would fail. Everything asked is kept. In the page, the script says
// where the page is scrolled to, answer by answer, and whether the link meant
// is at the point looked at, look by look.
function tabOn(script) {
  const asked = [];
  const connection = new EventEmitter();
  const next = (answer, what) => {
    if (answer instanceof Error) throw answer;
    if (Array.isArray(answer)) {
      if (!answer.length) throw new Error(`${what}: no answer left`);
      return answer.shift();
    }
    return answer || {};
  };
  connection.send = async (method, params) => {
    asked.push({ method, params });
    if (method === 'Runtime.evaluate') {
      if (script.evaluate instanceof Error) throw script.evaluate;
      return /elementFromPoint/.test(params.expression) ? next(script.looks, 'the look') : { result: { value: next(script.scroll === undefined ? 0 : script.scroll, 'the scroll position') } };
    }
    return next(script[method], method);
  };
  return { asked, tab: new Tab(connection, { targetId: 'page-1' }), wait: async () => {} };
}

// A link's box, 100 wide and 20 high, whose top edge is `y` pixels down: its centre is (150, y + 10).
const boxAt = (y) => ({ model: { content: [100, y, 200, y, 200, y + 20, 100, y + 20] } });
const THERE = (yes) => ({ result: { value: yes } });
const page = (boxes, looks, scroll) => ({ 'DOM.getDocument': { root: { nodeId: 1 } }, 'DOM.querySelector': { nodeId: 7 }, 'DOM.scrollIntoViewIfNeeded': {}, 'DOM.getBoxModel': boxes.map(boxAt), looks: looks.map(THERE), scroll });
const presses = (asked) => asked.filter((a) => a.method === 'Input.dispatchMouseEvent');
const looksAt = (asked) => asked.filter((a) => a.method === 'Runtime.evaluate' && /elementFromPoint/.test(a.params.expression));
const scrollAsked = (asked) => asked.filter((a) => a.method === 'Runtime.evaluate' && /scrollY/.test(a.params.expression)).length;

test('a link is clicked only once the page has stopped moving and the link meant is where the point is', async () => {
  const { asked, tab, wait } = tabOn(page([400, 460], [false, true], [0, 30, 60, 90, 90, 90, 90, 90, 0, 0, 0, 0, 0])); // still scrolling from the last wheel, then steady; then the page moved 60 px after the first measure
  assert.equal(await tab.clickLink('/guide/hydration', { wait }), true);
  assert.deepEqual(presses(asked).map((p) => [p.params.type, p.params.x, p.params.y]), [['mouseMoved', 150, 470], ['mousePressed', 150, 470], ['mouseReleased', 150, 470]], 'one click, at the point measured the second time');
  assert.equal(scrollAsked(asked), 13, 'asked thirteen times where the page is before the two measures: three answers while it moved and four the same, then five the same');
  const looks = looksAt(asked).map((a) => a.params.expression);
  assert.equal(looks.length, 2);
  assert.match(looks[0], /elementFromPoint\(px, py\)/, 'the page itself says what is at the point');
  assert.match(looks[0], /\)\(150,410,"\/guide\/hydration"\)$/, 'asked of the first point, for the very link that is meant');
  assert.match(looks[1], /\)\(150,470,"\/guide\/hydration"\)$/, 'then of the second');
});

test('a page that keeps moving has its link left alone, and a page that cannot answer the look too', async () => {
  const moving = tabOn(page([400, 460, 520], [false, false, false]));
  assert.equal(await moving.tab.clickLink('/guide/hydration', { wait: moving.wait }), false);
  assert.equal(presses(moving.asked).length, 0, 'the mouse is never pressed');
  assert.equal(moving.asked.filter((a) => a.method === 'DOM.getBoxModel').length, 3, 'measured three times, then given up');
  const silent = tabOn({ ...page([400], []), evaluate: new Error('the page went away') });
  assert.equal(await silent.tab.clickLink('/guide/hydration', { wait: silent.wait }), false);
  assert.equal(presses(silent.asked).length, 0);
  const changing = tabOn({ ...page([400], [true]), 'DOM.getBoxModel': new Error('node is gone') });
  assert.equal(await changing.tab.clickLink('/guide/hydration', { wait: changing.wait }), false, 'a link the page took away while it was being measured');
  assert.equal(presses(changing.asked).length, 0);
});

test('a page that never stops scrolling is not waited for for ever, and a link that is not there is not clicked', async () => {
  const endless = tabOn(page([400], [true], [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]));
  assert.equal(await endless.tab.clickLink('/guide/hydration', { wait: endless.wait, most: 4 }), true, 'measured all the same after four tries, and the look before the click is what guards it');
  assert.equal(scrollAsked(endless.asked), 4);
  const missing = tabOn({ ...page([400], [true]), 'DOM.querySelector': { nodeId: 0 } });
  assert.equal(await missing.tab.clickLink('/nowhere', { wait: missing.wait }), false);
  assert.equal(missing.asked.some((a) => a.method === 'DOM.getBoxModel'), false);
  const steady = tabOn(page([400], [true]));
  assert.equal(await steady.tab.clickLink('/guide/hydration', { wait: steady.wait }), true);
  assert.deepEqual(presses(steady.asked).map((p) => [p.params.x, p.params.y]), [[150, 410], [150, 410], [150, 410]]);
  assert.equal(steady.asked.filter((a) => a.method === 'DOM.getBoxModel').length, 1, 'measured once');
});
