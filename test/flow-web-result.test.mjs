import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { verifyFlowWebResult, downloadFlowWebOriginal } from '../src/flow-web-result.mjs';

// Completely synthetic SPA. The browser is offline, all routes are intercepted,
// and neither a signed-in profile nor any Google page is used.
const project = '11111111-1111-4111-8111-111111111111';
const media = '22222222-2222-4222-8222-222222222222';
const editor = '33333333-3333-4333-8333-333333333333';
const target = 'https://flow.google.com/project/' + project;
const prompt = '  Synthetic （试）🍊\nexact + punctuation  ';
const digest = createHash('sha256').update(prompt).digest('hex');
const executablePath = process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const skip = existsSync(executablePath) ? false : 'Install Playwright Chromium or set FLOW_TEST_CHROMIUM.';
if (skip && (process.env.FLOW_REQUIRE_BROWSER_TESTS === '1' || process.env.FLOW_TEST_CHROMIUM))
  throw new Error('Chromium browser tests are required. ' + skip);

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'flow-result-fixture-')));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: true });
  await context.route('**/*', route => route.request().url() === target ?
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>offline fixture only</body></html>' }) :
    route.abort());
  const page = await context.newPage();
  const reset = async (variant = 'png') => {
    await page.goto(target);
    await page.evaluate(async ({ media, project, editor, prompt, variant }) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      canvas.getContext('2d').fillRect(1, 1, 30, 30);
      window.attempts = { tiles: 0, large: 0, original: 0 };
      const url = canvas.toDataURL('image/' + variant);
      const $ = selector => document.querySelector(selector);
      const buildGrid = () => {
        document.body.innerHTML = '<flow-project-page><cdk-virtual-scroll-viewport class="tiles-container">' +
          '<flow-grid-tile-container role="group" aria-label="Not the original prompt">' +
          '<flow-image-tile><img class="image"></flow-image-tile></flow-grid-tile-container>' +
          '</cdk-virtual-scroll-viewport></flow-project-page>';
        const img = $('img');
        img.src = url;
        img.dataset.mediaId = media;
        if (variant === 'duplicate') $('flow-grid-tile-container').after($('flow-grid-tile-container').cloneNode(true));
        if (variant === 'recycled') img.onmousedown = () => { img.dataset.mediaId = editor; };
        img.onclick = () => {
          window.attempts.tiles++;
          const projectId = variant === 'other' ? media : project;
          const editorId = variant === 'same' ? media : variant === 'malformed' ? 'not-a-uuid' : editor;
          history.pushState(null, '', '/project/' + projectId + '/edit/' + editorId);
          document.body.innerHTML = '<flow-expandable-prompt><div class="prompt-text">' +
            '<span class="text-part"></span></div></flow-expandable-prompt>' +
            '<flow-editor-header><button aria-label="Download media">Save</button></flow-editor-header>';
          $('.text-part').textContent = variant === 'trim' ? prompt.trim() : prompt;
          if (variant === 'duplicate-prompt') $('.prompt-text').after($('.prompt-text').cloneNode(true));
          $('button').onclick = () => {
            const overlay = document.createElement('div');
            overlay.className = 'cdk-overlay-pane';
            overlay.innerHTML = '<div role="menu"><button role="menuitem">2K Upscaled</button>' +
              '<button role="menuitem" aria-label="1K Original size (1K)">1K</button></div>';
            document.body.append(overlay);
            const [large, full] = overlay.querySelectorAll('button');
            large.onclick = () => window.attempts.large++;
            if (variant === 'no-original') full.remove();
            if (variant === 'duplicate-choice') full.after(full.cloneNode(true));
            if (variant === 'cost-swap') full.onmousedown = () => full.setAttribute('aria-label', '2K Upscaled');
            if (variant === 'echo-swap') full.onmousedown = () => { $('.text-part').textContent = 'unrelated'; };
            full.onclick = () => {
              window.attempts.original++;
              const bytes = variant === 'invalid' ? new TextEncoder().encode('<html>not an image</html>') :
                Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
              const a = document.createElement('a');
              a.download = '../../untrusted.exe';
              a.href = variant === 'data-url' ? url : URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
              a.click();
              overlay.remove();
            };
          };
        };
      };
      window.onpopstate = buildGrid;
      buildGrid();
      await $('img').decode();
    }, { media, project, editor, prompt, variant });
  };
  const counts = () => page.evaluate(() => window.attempts);
  const verify = options => verifyFlowWebResult(page, target, media, digest, options);
  const save = () => downloadFlowWebOriginal(page, target, media, digest, dir);
  return { reset, page, dir, counts, verify, save };
}

test('editor identity follows the clicked tile, not the generated title or media UUID', { skip }, async t => {
  const { reset, page, counts, verify } = await fixture(t);
  await reset();
  assert.deepEqual(await verify(), { state: 'completed', cardId: media });
  assert.equal(page.url(), target);
  assert.deepEqual(await counts(), { tiles: 1, original: 0, large: 0 });
  await reset('same');
  assert.deepEqual(await verify(), { state: 'completed', cardId: media });
  await reset();
  await verify({ leaveOpen: true });
  assert.equal(page.url(), target + '/edit/' + editor);
  await assert.rejects(verify(), { code: 'WRONG_PROJECT' });
});

test('reject duplicate/recycled cards, changed project, invalid route and inexact or repeated prompt', { skip }, async t => {
  const { reset, counts, verify } = await fixture(t);
  for (const mode of ['duplicate', 'recycled', 'other', 'malformed', 'trim', 'duplicate-prompt']) {
    await reset(mode);
    await assert.rejects(verify(), { code: mode === 'other' ? 'WRONG_PROJECT' : 'LOW_CONFIDENCE' }, mode);
    const tally = await counts();
    if (mode === 'duplicate' || mode === 'recycled') assert.equal(tally.tiles, 0);
    assert.equal(tally.original + tally.large, 0);
  }
});

test('original-size menu downloads PNG/JPEG/WebP from browser blobs, ignoring suggested names', { skip }, async t => {
  const { reset, page, dir, counts, save } = await fixture(t);
  for (const mode of ['png', 'jpeg', 'webp']) {
    await reset(mode);
    const file = await save();
    assert.equal(page.url(), target);
    assert.equal(dirname(file.path), dir);
    assert.match(basename(file.path), /^flow-[a-f0-9-]{36}\.(?:png|jpg|webp)$/);
    assert.ok(file.path.endsWith(mode === 'jpeg' ? '.jpg' : '.' + mode));
    assert.equal((await readFile(file.path)).length, file.bytes);
    assert.deepEqual(await counts(), { tiles: 1, original: 1, large: 0 });
  }
});

test('no fallback to upscaled, changed, invalid, or non-blob output', { skip }, async t => {
  const { reset, dir, counts, save } = await fixture(t);
  for (const mode of ['no-original', 'duplicate-choice', 'cost-swap', 'echo-swap', 'invalid', 'data-url']) {
    await reset(mode);
    await assert.rejects(save(), e => ['NOT_SUPPORTED', 'LOW_CONFIDENCE', 'OUTPUT_INVALID', 'DOWNLOAD_FAILED'].includes(e.code), mode);
    const tally = await counts();
    assert.equal(tally.large, 0);
    assert.equal(tally.original, ['invalid', 'data-url'].includes(mode) ? 1 : 0);
    assert.deepEqual(await readdir(dir), []);
  }
});
