import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { bindFlowWebBaseline, observeFlowWebJob, readFlowWebBaseline } from '../src/flow-web-receipt.mjs';

const executablePath = process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const skip = existsSync(executablePath) ? false : 'Install Playwright Chromium or set FLOW_TEST_CHROMIUM.';
if (skip && (process.env.FLOW_REQUIRE_BROWSER_TESTS === '1' || process.env.FLOW_TEST_CHROMIUM))
  throw new Error('Chromium browser tests are required. ' + skip);

const target = 'https://flow.google.com/project/00000000-1111-4111-8111-111111111111';
const old = 'aaaaaaaa-1111-4111-8111-111111111111';
const fresh = 'bbbbbbbb-2222-4222-8222-222222222222';
const other = 'cccccccc-3333-4333-8333-333333333333';
const prompt = ' 🍊 我想要这张图\nOnly the original  ';
const promptDigest = createHash('sha256').update(prompt).digest('hex');
const blank = '<p>Start creating or drop media</p>';
const card = content => '<flow-grid-tile-container role="group">' + content + '</flow-grid-tile-container>';
const image = id => card('<flow-image-tile><img class="image" data-media-id="' + id + '"></flow-image-tile>');
const pending = card('<flow-pending-tile><span class="prompt-text"></span></flow-pending-tile>');
const grid = content => '<cdk-virtual-scroll-viewport class="tiles-container">' +
  '<div class="cdk-virtual-scroll-content-wrapper"><div class="virtual-scroll-container">' +
  '<div class="tile-row virtual-item-container">' + content + '</div></div></div>' +
  '<div class="cdk-virtual-scroll-spacer"></div></cdk-virtual-scroll-viewport>';

// Only a local, intercepted SPA; no network, existing profiles or generated assets.
async function fixture(t) {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  await context.route('**/*', route => route.request().url() === target ?
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }) : route.abort());
  const page = await context.newPage();
  await page.goto(target);
  async function render(html, variant) {
    await page.evaluate(async ({ html, variant, prompt, other }) => {
      document.body.innerHTML = '<style>' +
        'flow-project-page,flow-prompt-box,cdk-virtual-scroll-viewport,flow-image-tile,flow-pending-tile {display:block}' +
        '.tiles-container {width:720px;height:260px;overflow:auto;position:relative}' +
        '.cdk-virtual-scroll-content-wrapper {position:absolute;left:0;top:0;transform:translateY(0px)}' +
        '.tile-row {display:flex} flow-grid-tile-container {display:block;width:180px;height:160px}' +
        '.prompt-text {white-space:pre-wrap}' +
        '</style><flow-project-page>' + html +
        '<flow-prompt-box><div contenteditable="true" role="textbox"></div><button>Generate</button></flow-prompt-box>' +
        '</flow-project-page>';
      const gallery = document.querySelector('flow-project-page');
      window.clicks = [];
      document.onclick = e => window.clicks.push(e.target.dataset.mediaId || 'other');
      for (const node of gallery.querySelectorAll('[role=group] flow-pending-tile')) {
        if (variant === 'label') node.parentElement.setAttribute('aria-label', prompt);
        else if (variant !== 'missing') node.querySelector('span').textContent =
          variant === 'trim' ? prompt.trim() : prompt;
      }
      for (const img of gallery.querySelectorAll('[role=group] img')) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        img.src = canvas.toDataURL();
        await img.decode();
        img.closest('[role=group]').setAttribute('aria-label', 'Machine generated title');
        img.onclick = () => {
          history.pushState(null, '', (variant === 'wrong' ? '/project/' + other : location.pathname) + '/edit/' + other);
          gallery.remove();
          const detail = document.createElement('flow-expandable-prompt');
          detail.innerHTML = '<div class="prompt-text"></div><button>Download</button>';
          detail.firstElementChild.textContent = variant === 'not-this' ? prompt.trim() : prompt;
          document.body.append(detail);
          window.onpopstate = () => {
            if (variant === 'late') gallery.querySelector('img').dataset.mediaId = other;
            detail.replaceWith(gallery);
          };
        };
      }
    }, { html, variant, prompt, other });
  }
  const baseline = () => readFlowWebBaseline(page, target);
  const observe = (ids = [], cardId) => observeFlowWebJob(page, target, ids, { cardId, promptDigest });
  const clicks = () => page.evaluate(() => window.clicks);
  const rejected = () => assert.rejects(baseline(), { code: 'LOW_CONFIDENCE', message: 'LOW_CONFIDENCE' });
  return { page, render, baseline, observe, clicks, rejected };
}

test('only a verified project empty state permits an empty baseline; a draft is not a gallery', { skip }, async t => {
  const { page, render, baseline, rejected, observe, clicks } = await fixture(t);
  await render(blank);
  assert.deepEqual(await baseline(), []);
  assert.deepEqual(await observe(), { state: 'waiting', reason: 'NO_NEW_TILE' });
  await page.evaluate(() => document.querySelector('flow-prompt-box').hidden = true);
  await rejected();
  for (const html of ['', '<div hidden>' + blank + '</div>', '<div contenteditable>' + blank + '</div>',
    '<textarea>Start creating or drop media</textarea>', blank + blank, blank + grid(image(old)),
    blank + '<flow-pending-tile>other</flow-pending-tile>', blank + '<flow-video-tile></flow-video-tile>',
    blank + '<div role="progressbar">Loading</div>',
    blank + '<cdk-virtual-scroll-viewport class="tiles-container">Unknown</cdk-virtual-scroll-viewport>',
    blank + '<cdk-virtual-scroll-viewport class="tiles-container">' +
      '<div class="cdk-virtual-scroll-spacer" style="height:80px"></div></cdk-virtual-scroll-viewport>']) {
    await render(html);
    await rejected();
    assert.deepEqual(await clicks(), []);
  }
  await render('');
  await page.evaluate(() => { document.querySelector('[role=textbox]').textContent = 'Start creating or drop media'; });
  await rejected();
  await page.evaluate(() => history.pushState(null, '', '?other'));
  await assert.rejects(baseline(), { code: 'WRONG_PROJECT' });
  assert.deepEqual(await observe(), { state: 'ambiguous', reason: 'WRONG_PROJECT' });
});

test('complete bounded image gallery, no missing, duplicate, hidden, virtualized or unidentified cards', { skip }, async t => {
  const { page, render, baseline, rejected, clicks } = await fixture(t);
  await render(grid(image(old) + image(fresh)));
  assert.deepEqual(await baseline(), [old, fresh]);
  const guard = await page.evaluateHandle(bindFlowWebBaseline, { targetUrl: target, baseline: [fresh, old] });
  try {
    assert.equal(await guard.evaluate(check => check()), true);
    await page.evaluate(() => document.querySelector('img').removeAttribute('data-media-id'));
    assert.equal(await guard.evaluate(check => check()), false);
  } finally { await guard.dispose(); }
  await rejected();
  for (const html of [grid(''), grid(image(old)) + grid(image(fresh)), grid(image('not-an-id')),
    grid(image(old) + image(old.toUpperCase())), grid(card('unsupported')), grid(pending),
    grid(image(old) + card('<flow-video-tile></flow-video-tile>')), grid(image(old) + '<img>')]) {
    await render(html);
    await rejected();
  }
  for (const selector of ['.tiles-container', '.cdk-virtual-scroll-content-wrapper', '.cdk-virtual-scroll-spacer',
    '[role=group]', 'img', 'aria', 'scroll']) {
    await render(grid(image(old)));
    await page.evaluate(selector => {
      const el = document.querySelector(selector);
      if (selector === '.tiles-container') el.style.height = '50px';
      else if (selector === '.cdk-virtual-scroll-content-wrapper') el.style.transform = 'translateY(20px)';
      else if (selector === '.cdk-virtual-scroll-spacer') el.style.height = '7000px';
      else if (selector === 'aria') document.querySelector('[role=group]').setAttribute('aria-setsize', '2');
      else if (selector === 'scroll') {
        document.querySelector('.cdk-virtual-scroll-spacer').style.height = '7000px';
        document.querySelector('.tiles-container').scrollTop = 70;
      } else el.style.visibility = 'hidden';
    }, selector);
    await rejected();
  }
  assert.deepEqual(await clicks(), []);
});

test('only the measured CDK footer, never additional media, may extend below the viewport', { skip }, async t => {
  const { page, render, baseline, rejected, clicks } = await fixture(t);
  const guard = await page.evaluateHandle(bindFlowWebBaseline, { targetUrl: target, baseline: [old] });
  try {
    for (const mutation of ['tall', 'offset', 'stale', 'unknown', 'media', 'scrolled', 'gap']) {
      await render(grid(image(old)));
      const geometry = await page.evaluate(() => {
        const viewport = document.querySelector('.tiles-container');
        viewport.style.cssText = 'position:fixed;left:248px;top:76px;width:1000px;height:644px;scrollbar-width:none';
        const [wrapper, spacer] = viewport.children;
        wrapper.style.width = '100%';
        spacer.style.height = '250px';
        const tile = document.querySelector('[role=group]');
        tile.style.cssText = 'width:444.4px;height:250px';
        const footer = document.createElement('div');
        footer.className = 'tile-view-footer';
        footer.style.height = '572px';
        wrapper.append(footer);
        return [viewport.clientHeight, viewport.scrollHeight, spacer.offsetHeight, wrapper.offsetHeight];
      });
      assert.deepEqual(geometry, [644, 822, 250, 822]);
      assert.deepEqual(await baseline(), [old]);
      assert.equal(await guard.evaluate(check => check()), true);
      await page.evaluate(mutation => {
        const viewport = document.querySelector('.tiles-container');
        const [wrapper, spacer] = viewport.children;
        const [rows, footer] = wrapper.children;
        if (mutation === 'tall') spacer.style.height = '700px';
        if (mutation === 'offset') wrapper.style.transform = 'translateY(25px)';
        if (mutation === 'stale') spacer.style.height = '350px';
        if (mutation === 'unknown') footer.className = 'unknown';
        if (mutation === 'media') footer.innerHTML = '<video></video>';
        if (mutation === 'scrolled') viewport.scrollTop = 30;
        if (mutation === 'gap') { rows.style.height = '350px'; spacer.style.height = '350px'; }
      }, mutation);
      assert.equal(await guard.evaluate(check => check()), false, mutation);
      await rejected();
    }
  } finally { await guard.dispose(); }
  assert.deepEqual(await clicks(), []);
});

test('exact text or accessible name proves a pending UI receipt, never an invented media ID', { skip }, async t => {
  const { page, render, observe, clicks } = await fixture(t);
  for (const mode of ['text', 'label']) {
    await render(grid(image(old) + pending), mode);
    assert.deepEqual(await observe([old]), { state: 'pending', accepted: true });
    assert.deepEqual(await observe([old], fresh), { state: 'ambiguous', reason: 'PIN_MISMATCH' });
    assert.deepEqual(await clicks(), []);
  }
  await render(grid(pending), 'missing');
  assert.deepEqual(await observe(), { state: 'waiting', reason: 'PENDING_ECHO_MISSING' });
  await render(grid(pending), 'trim');
  assert.deepEqual(await observe(), { state: 'ambiguous', reason: 'PENDING_ECHO_MISMATCH' });
  for (const variant of ['hidden', 'opacity', 'aria']) {
    await render(grid(pending));
    await page.evaluate(mode => {
      const span = document.querySelector('.prompt-text');
      if (mode === 'hidden') span.hidden = true;
      if (mode === 'aria') span.setAttribute('aria-hidden', 'true');
      if (mode === 'opacity') span.style.opacity = '0';
    }, variant);
    assert.notEqual((await observe()).accepted, true);
  }
  assert.deepEqual(await clicks(), []);
});

test('a single matching pending tile may settle, but cannot authorize dispatch or prove acceptance yet', { skip }, async t => {
  const { page, render, rejected, observe, clicks } = await fixture(t);
  const guard = await page.evaluateHandle(bindFlowWebBaseline, { targetUrl: target, baseline: [old] });
  try {
    for (const mode of ['clip', 'footer']) {
      await render(grid(image(old) + pending));
      await page.evaluate(mode => {
        if (mode === 'clip') {
          document.querySelector('flow-pending-tile').parentElement.style.transform = 'translateY(-8px)';
          return;
        }
        const [wrapper, spacer] = document.querySelector('.tiles-container').children;
        const footer = document.createElement('div');
        footer.className = 'tile-view-footer';
        footer.style.height = '200px';
        wrapper.append(footer);
        spacer.style.height = '150px'; // Measured row is still 160px.
      }, mode);
      await rejected();
      assert.equal(await guard.evaluate(check => check()), false);
      assert.deepEqual(await observe([old]), { state: 'waiting', reason: 'LAYOUT_SETTLING' });
      await page.evaluate(mode => {
        if (mode === 'clip') document.querySelector('flow-pending-tile').parentElement.style.transform = '';
        else document.querySelector('.cdk-virtual-scroll-spacer').style.height = '160px';
      }, mode);
      assert.deepEqual(await observe([old]), { state: 'pending', accepted: true });
      assert.equal(await guard.evaluate(check => check()), false);
      assert.deepEqual(await clicks(), []);
    }
  } finally { await guard.dispose(); }
});

test('layout animation never excuses conflicting evidence or opaque cards', { skip }, async t => {
  const { page, render, observe, clicks } = await fixture(t);
  for (const [cards, variant, reason] of [
    [image(old) + pending, 'trim', 'PENDING_ECHO_MISMATCH'],
    [image(old) + pending, 'conflict', 'PENDING_ECHO_MISMATCH'],
    [image(other) + pending, 'text', 'BASELINE_CHANGED'],
    [image(old) + image(other) + pending, 'text', 'COMPETING_TILES'],
    [image(old) + pending, 'missing', 'GALLERY_BOUNDS'],
    [image(old) + pending, 'unloaded', 'GALLERY_BOUNDS'],
    [image(old) + pending + pending, 'text', 'GALLERY_BOUNDS'],
    [image(old) + pending + card('unidentified'), 'text', 'UNSUPPORTED_TILE'],
    [image(old) + pending + image(old), 'text', 'MEDIA_ID_INVALID'],
  ]) {
    await render(grid(cards), variant);
    await page.evaluate(mode => {
      const tile = document.querySelector('flow-pending-tile').parentElement;
      if (mode === 'conflict') tile.setAttribute('aria-label', 'different visible name');
      if (mode === 'unloaded') Object.defineProperty(document.querySelector('img'), 'complete', { value: false });
      tile.style.transform = 'translateY(-8px)';
    }, variant);
    assert.deepEqual(await observe([old]), { state: 'ambiguous', reason });
    assert.deepEqual(await clicks(), []);
  }
});

test('no receipt for an old result, disappearing baseline, competing or unpinned replacement', { skip }, async t => {
  const { render, observe, clicks } = await fixture(t);
  await render(grid(image(old)));
  assert.deepEqual(await observe([old]), { state: 'waiting', reason: 'NO_NEW_TILE' });
  assert.deepEqual(await observe([fresh]), { state: 'ambiguous', reason: 'BASELINE_CHANGED' });
  assert.deepEqual(await observe([], fresh), { state: 'ambiguous', reason: 'PIN_MISMATCH' });
  assert.deepEqual(await observe([old, old]), { state: 'ambiguous', reason: 'INVALID_EVIDENCE' });
  assert.deepEqual(await clicks(), []);
  for (const [cards, reason] of [
    [pending + pending, 'COMPETING_TILES'], [pending + image(fresh), 'COMPETING_TILES'],
    [image(fresh) + image(other), 'COMPETING_TILES'], [image(fresh) + card('unknown'), 'UNSUPPORTED_TILE'],
    [image(fresh) + image(fresh), 'MEDIA_ID_INVALID']]) {
    await render(grid(image(old) + cards));
    assert.deepEqual(await observe([old]), { state: 'ambiguous', reason });
    assert.deepEqual(await clicks(), []);
  }
});

test('fast completion requires the one new media editor, exact prompt, unchanged project and restored gallery', { skip }, async t => {
  const { page, render, observe, clicks } = await fixture(t);
  const reasons = { 'not-this': 'DETAIL_UNVERIFIED', late: 'RESTORE_CHANGED', wrong: 'WRONG_PROJECT' };
  for (const variant of ['match', 'not-this', 'late', 'wrong']) {
    await render(grid(image(fresh) + image(old)), variant);
    assert.deepEqual(await observe([old]), variant === 'match' ?
      { state: 'completed', cardId: fresh, accepted: true } : { state: 'ambiguous', reason: reasons[variant] }, variant);
    assert.deepEqual(await clicks(), [fresh]);
    if (variant !== 'wrong') assert.equal(page.url(), target);
  }
});

test('private browser failure details never escape the receipt adapter', async () => {
  const page = { url: () => target, evaluate: async () => { throw Error(prompt); } };
  await assert.rejects(readFlowWebBaseline(page, target), { code: 'LOW_CONFIDENCE', message: 'LOW_CONFIDENCE' });
  assert.deepEqual(await observeFlowWebJob(page, target, [], { promptDigest }),
    { state: 'ambiguous', reason: 'OBSERVE_FAILED' });
  page.evaluate = async () => ({ state: 'ambiguous', reason: prompt });
  assert.deepEqual(await observeFlowWebJob(page, target, [], { promptDigest }),
    { state: 'ambiguous', reason: 'GALLERY_STRUCTURE' });
});
