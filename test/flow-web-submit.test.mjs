import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { prepareFlowWebSubmit as prepare, dispatchFlowWebSubmit as dispatch } from '../src/flow-web-submit.mjs';

const base = 'https://flow.google.com/project/11112222-3333-4444-aaaa-555566667777';
const spec = { kind: 'image', model: 'Nano Banana 3', resolution: '1K', maxCredits: 0,
  aspectRatio: '16:9', prompt: 'A green vase on the balcony 绿叶', references: [] };
const executablePath = process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const missing = !existsSync(executablePath);
if (missing && (process.env.FLOW_REQUIRE_BROWSER_TESTS === '1' || process.env.FLOW_TEST_CHROMIUM)) throw Error('Chromium required.');
const skip = missing ? 'Chromium is not installed' : false;

const fixture = '<!doctype html><meta charset="utf-8"><style>flow-prompt-box,flow-prompt-box-settings {display:block} [contenteditable] {min-height:30px;white-space:pre-wrap}</style>' +
  '<flow-prompt-box><form><flow-agent-mode-switch><button type="button" aria-label="Flow Agent" aria-pressed="false">Agent</button></flow-agent-mode-switch>' +
  '<flow-rich-text-editor><div contenteditable="true" role="textbox"><p><br></p></div></flow-rich-text-editor>' +
  '<button type="button" class="settings-trigger-button" aria-label="Settings trigger">🍌 Nano Banana 3<br>crop_16_9<br>x1</button>' +
  '<flow-generate-icon-button><button disabled type="submit" aria-label="Start generation"><span>Start</span></button></flow-generate-icon-button>' +
  '</form></flow-prompt-box><div class="cdk-overlay-pane"></div>' +
  '<template><flow-prompt-box-settings class="settings-content-overlay">' +
  [['Mode', 'Image'], ['Image resolution', '1k'], ['Output count', 'x1']].map(([name, value]) =>
    '<flow-toggles aria-label="' + name + '"><button role="radio" aria-checked="true"><span class="toggle-text">' + value + '</span></button></flow-toggles>').join('') +
  '<button aria-label="Select model family">🍌 Nano Banana 3<br>arrow_drop_down</button>' +
  '<button aria-label="Aspect ratio: 16:9">16:9</button><a href="?p=g1_ai_credit_menu"></a></flow-prompt-box-settings></template>' +
  '<script>' +
  'window.cost="0 credits"; window.toggles=window.clicks=window.submits=window.inputs=0;' +
  'window.box=document.querySelector("flow-prompt-box");window.editor=box.querySelector("[contenteditable]");' +
  'window.go=box.querySelector("[type=submit]");window.trigger=box.querySelector(".settings-trigger-button");' +
  'const menu=document.querySelector(".cdk-overlay-pane");' +
  'trigger.onclick=()=>{toggles++; if(menu.children.length){menu.replaceChildren();return}' +
  'menu.append(document.querySelector("template").content.cloneNode(true));menu.querySelector("a").innerText=cost;};' +
  'editor.oninput=()=>{inputs++;go.disabled=!editor.innerText.trim()};' +
  'document.addEventListener("click",e=>{if(e.target.closest("[aria-label=\'Start generation\']")) clicks++});' +
  'box.querySelector("form").onsubmit=e=>{e.preventDefault();submits++};</script>';

async function setup(t) {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', r => r.request().url() === base
    ? r.fulfill({ contentType: 'text/html', body: fixture }) : r.abort());
  const page = await context.newPage();
  await page.goto(base);
  return page;
}
async function counts(page) {
  return page.evaluate(() => [clicks, submits, inputs, toggles]);
}

test('web submit pins one real click after two zero quotes and cannot replay', { skip }, async t => {
  const page = await setup(t);
  const first = await prepare(page, base, spec);
  assert.equal(first.credits, 0);
  assert.deepEqual(await counts(page), [0, 0, 1, 2]);
  assert.equal(await page.evaluate(() => editor.innerText), spec.prompt);
  const second = await prepare(page, base, spec); // Same draft, no second fill.
  await assert.rejects(dispatch(page, base, spec, first), { code: 'CONFLICT' });
  await assert.rejects(dispatch(page, base, spec, { ...second }), { code: 'CONFLICT' });
  assert.deepEqual(await dispatch(page, base, { ...spec }, second), { clicked: true });
  await assert.rejects(dispatch(page, base, spec, second), { code: 'CONFLICT' });
  assert.deepEqual(await counts(page), [1, 1, 1, 6]);
});

test('web submit refuses unavailable, nonzero and late-changing quotes', { skip }, async t => {
  const page = await setup(t);
  for (const cost of ['not yet available', '1 credit']) {
    const code = cost === '1 credit' ? 'CREDIT_LIMIT' : 'UI_CHANGED';
    await page.evaluate(value => { window.cost = value; }, cost);
    await assert.rejects(prepare(page, base, spec), { code });
    await page.evaluate(() => { window.cost = '0 credits'; });
    const prepared = await prepare(page, base, spec);
    await page.evaluate(value => { window.cost = value; }, cost);
    await assert.rejects(dispatch(page, base, spec, prepared), { code, definitelyNotDispatched: true });
    await assert.rejects(dispatch(page, base, spec, prepared), { code: 'CONFLICT' });
  }
  await page.evaluate(() => { window.cost = '0 credits'; });
  for (const mutation of [['a', '2 credits'], ['[aria-label="Select model family"]', 'Nano Banana Pro'],
    ['[aria-label="Image resolution"] .toggle-text', '2k']]) {
    const prepared = await prepare(page, base, spec);
    await page.evaluate(([selector, value]) => {
      trigger.onpointerdown = () => {
        const node = document.querySelector('flow-prompt-box-settings ' + selector);
        if (node) { node.innerText = value; trigger.onpointerdown = null; }
      };
    }, mutation);
    await assert.rejects(dispatch(page, base, spec, prepared), { code: 'UI_CHANGED', definitelyNotDispatched: true });
  }
  assert.deepEqual((await counts(page)).slice(0, 2), [0, 0]);
});

test('web submit validates the pinned gallery before and during click; uncertain dispatch stays consumed', { skip }, async t => {
  const page = await setup(t);
  const validateBaseline = await page.evaluateHandle(() => () => !window.changed);
  const initial = await prepare(page, base, spec);
  await page.evaluate(() => { window.changed = true; });
  await assert.rejects(dispatch(page, base, spec, initial, { validateBaseline }), { definitelyNotDispatched: true });
  await page.evaluate(() => { window.changed = false; go.onpointerdown = () => { window.changed = true; }; });
  const prepared = await prepare(page, base, spec);
  await assert.rejects(dispatch(page, base, spec, prepared, { validateBaseline }), e =>
    e.code === 'SUBMIT_UNKNOWN' && !e.definitelyNotDispatched);
  await assert.rejects(dispatch(page, base, spec, prepared, { validateBaseline }), { code: 'CONFLICT' });
  assert.deepEqual((await counts(page)).slice(0, 2), [0, 0]);
  await validateBaseline.dispose();
});

test('web submit refuses unsupported jobs, duplicate controls, drafts and attachments without editing', { skip }, async t => {
  const page = await setup(t);
  for (const change of [{ kind: 'edit' }, { references: ['asset.png'] }, { resolution: '2K' },
    { maxCredits: 1 }, { aspectRatio: '1:1' }, { outputCount: 2 }, { model: 'Nano Banana Pro' }]) {
    await assert.rejects(prepare(page, base, { ...spec, ...change }));
  }
  await assert.rejects(prepare(page, base + '/', spec), { code: 'WRONG_PROJECT' });
  for (const mutate of [
    () => { editor.innerText = 'A private draft'; },
    () => box.append(document.createElement('img')),
    () => { box.querySelector('[aria-pressed]').setAttribute('aria-pressed', 'true'); },
    () => go.after(go.cloneNode(true)),
    () => editor.after(editor.cloneNode(true)),
    () => { trigger.innerText = '🍌 Nano Banana 3\ncrop_16_9\nx2'; },
  ]) {
    await page.evaluate(mutate);
    await assert.rejects(prepare(page, base, spec));
    assert.deepEqual(await counts(page), [0, 0, 0, 0]);
    await page.reload();
  }
  await page.evaluate(() => { editor.onfocus = () => { editor.innerText = 'Draft restored on focus'; }; });
  await assert.rejects(prepare(page, base, spec));
  assert.equal(await page.evaluate(() => editor.innerText), 'Draft restored on focus');
  assert.deepEqual(await counts(page), [0, 0, 0, 0]);
});

test('web submit rejects changed project, approval and prompt; blocks hover or pointer-time replacements', { skip }, async t => {
  const page = await setup(t);
  const first = await prepare(page, base, spec);
  await assert.rejects(dispatch(page, base, { ...spec, prompt: 'Something else' }, first), { code: 'CONFLICT' });
  for (const mutate of [
    () => { editor.innerText = 'A different draft'; },
    () => { history.replaceState(null, '', location.pathname + '/'); },
    () => { go.onpointerover = () => { trigger.innerText = '🍌 Nano Banana 3\ncrop_16_9\nx2'; }; },
    () => { go.onpointerdown = () => { editor.innerText = 'Changed'; }; },
    () => { go.onmousedown = () => { go.replaceWith(go.cloneNode(true)); }; },
  ]) {
    await page.goto(base);
    const prepared = await prepare(page, base, spec);
    await page.evaluate(mutate);
    await assert.rejects(dispatch(page, base, spec, prepared));
    assert.deepEqual((await counts(page)).slice(0, 2), [0, 0]);
  }
});
