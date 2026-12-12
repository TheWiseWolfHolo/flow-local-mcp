// A tile's accessible name is a generated title, not proof of its prompt.
// Open the exact image; never infer an editor route from a media UUID.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const grid = 'flow-project-page cdk-virtual-scroll-viewport.tiles-container';
const tiles = 'flow-grid-tile-container[role="group"]';
const image = 'flow-image-tile img.image[data-media-id]';
const echo = 'flow-expandable-prompt .prompt-text';
const header = 'flow-editor-header button[aria-label="Download media"]';
const menu = '.cdk-overlay-pane [role="menu"]';
const original = '1K Original size (1K)';
const timeout = 8000;
const maxBytes = 32 * 1024 * 1024;

class ResultError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function requireThat(ok, code = 'LOW_CONFIDENCE') {
  if (!ok) throw new ResultError(code);
}
function checkProject(target, mediaId, digest) {
  const project = typeof target === 'string' && target.match(/^https:\/\/flow\.google\.com\/project\/([^/?#]+)\/?$/);
  requireThat(project && uuid.test(project[1]), 'WRONG_PROJECT');
  requireThat(typeof mediaId === 'string' && uuid.test(mediaId) &&
    typeof digest === 'string' && /^[\da-f]{64}$/.test(digest));
}
function checkEditor(url, target) {
  const prefix = target.replace(/\/$/, '') + '/edit/';
  requireThat(url.startsWith(prefix), 'WRONG_PROJECT');
  const editor = url.slice(prefix.length).replace(/\/$/, '');
  requireThat(uuid.test(editor));
}

// These guards stay in the renderer. They deliberately do not return titles, prompts,
// signed links or screenshot content. Pin both the element and the event-time state.
function arm({ node, url, match, detail }) {
  const text = node.textContent, name = node.getAttribute('aria-label');
  const tile = match ? node.closest(match.tiles) : null;
  function valid() {
    if (location.href !== url || !node.isConnected || !node.getClientRects().length ||
        node.closest('[hidden],[inert],[aria-disabled=true],[aria-hidden=true]') || node.matches(':disabled') ||
        !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    if (match) {
      const grids = document.querySelectorAll(match.grid);
      const candidates = [...document.querySelectorAll(match.grid + ' ' + match.tiles + ' ' + match.image)]
        .filter(img => img.dataset.mediaId === match.mediaId);
      return grids.length === 1 && candidates.length === 1 && candidates[0] === node &&
        tile && node.closest(match.tiles) === tile && tile.querySelectorAll(match.image).length === 1 &&
        node.complete && node.naturalWidth > 0 && !document.querySelector(match.echo);
    }
    return detail.valid() && node.textContent === text && node.getAttribute('aria-label') === name &&
      !node.hasAttribute('aria-labelledby') && (node.matches(headerSelector()) ?
        document.querySelectorAll(headerSelector()).length === 1 :
        node.matches('.cdk-overlay-pane [role=menu] button[role=menuitem]') &&
        document.querySelectorAll('.cdk-overlay-pane [role=menu]').length === 1);
  }
  function headerSelector() { return 'flow-editor-header button[aria-label="Download media"]'; }
  if (!valid()) return null;
  let clicked = false, blocked = false;
  function guard(event) {
    if (blocked || clicked || !event.composedPath().includes(node) || !valid()) {
      blocked = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.type === 'click') clicked = true;
  }
  const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const key of events) window.addEventListener(key, guard, true);
  return () => {
    for (const key of events) window.removeEventListener(key, guard, true);
    return clicked && !blocked;
  };
}
async function click(page, locator, url, detail, match) {
  requireThat(await locator.count() === 1);
  const node = await locator.elementHandle({ timeout });
  let proof;
  try {
    proof = await page.evaluateHandle(arm, { node, url, match, detail });
    requireThat(await proof.evaluate(fn => typeof fn === 'function'));
    requireThat(await locator.evaluate((current, pinned) => current === pinned, node, { timeout }));
    await node.click({ timeout });
    requireThat(await proof.evaluate(fn => fn()));
  } finally {
    await proof?.evaluate(fn => fn?.()).catch(() => {});
    await proof?.dispose().catch(() => {});
    await node?.dispose().catch(() => {});
  }
}
async function attest({ editor, digest, echo }) {
  const matches = document.querySelectorAll(echo);
  if (matches.length !== 1) return null;
  const node = matches[0], text = node.textContent;
  function valid() {
    const current = document.querySelectorAll(echo);
    return location.href === editor && current.length === 1 && current[0] === node &&
      !!text && node.textContent === text && !!node.getClientRects().length &&
      !node.closest('[hidden],[inert],[aria-hidden=true]') &&
      node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }
  if (!valid()) return null;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const actual = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  return actual === digest && valid() ? { valid } : null;
}

async function withResult(page, target, mediaId, digest, leaveOpen, consume) {
  let detail, editor;
  try {
    checkProject(target, mediaId, digest);
    requireThat(page.url() === target, 'WRONG_PROJECT');
    const selector = grid + ' ' + tiles + ' ' + image + '[data-media-id="' + mediaId + '"]';
    const candidate = page.locator(selector);
    await candidate.waitFor({ state: 'visible', timeout });
    await page.waitForFunction(s => {
      const matches = document.querySelectorAll(s);
      return matches.length === 1 && matches[0].complete && matches[0].naturalWidth > 0;
    }, selector, { timeout });
    await click(page, candidate, target, undefined, { grid, tiles, image, echo, mediaId });
    await page.waitForURL(url => url.href !== target, { timeout, waitUntil: 'commit' });
    const landed = page.url();
    checkEditor(landed, target);
    editor = landed;
    await page.locator(echo).waitFor({ state: 'visible', timeout });
    detail = await page.evaluateHandle(attest, { editor, digest, echo });
    requireThat(await detail.evaluate(d => d?.valid()));
    return await consume(editor, detail);
  } catch (error) {
    // Playwright diagnostics can include the user's prompt, URLs, paths or page text.
    throw error instanceof ResultError ? error : new ResultError('LOW_CONFIDENCE');
  } finally {
    await detail?.dispose().catch(() => {});
    // Restore only our own editor. Never go back through an unknown account/login page.
    if (!leaveOpen && editor && page.url() === editor) {
      try {
        const canBack = await page.evaluate(target => {
          const n = window.navigation;
          return n?.entries()[n.currentEntry.index - 1]?.url === target;
        }, target);
        if (canBack) await page.goBack({ waitUntil: 'domcontentloaded', timeout });
        else await page.goto(target, { waitUntil: 'domcontentloaded', timeout });
        requireThat(page.url() === target, 'WRONG_PROJECT');
        await page.locator(grid).waitFor({ state: 'visible', timeout });
      } catch { throw new ResultError('WRONG_PROJECT'); }
    }
  }
}

export function verifyFlowWebResult(page, targetUrl, mediaId, promptDigest, { leaveOpen = false } = {}) {
  return withResult(page, targetUrl, mediaId, promptDigest, leaveOpen,
    () => ({ state: 'completed', cardId: mediaId }));
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ResultError('DOWNLOAD_FAILED')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// File signatures and container lengths, not a decoder or assurance of visual content.
function format(bytes) {
  if (bytes.length >= 45 && bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('latin1', 12, 16) === 'IHDR' &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 &&
      bytes.toString('hex', bytes.length - 12) === '0000000049454e44ae426082') {
    let data = false, at = 8;
    while (at + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8);
      if (type === 'IDAT' && length > 0) data = true;
      at += length + 12;
      if (type === 'IEND') return at === bytes.length && data ? 'png' : null;
    }
  }
  if (bytes.length >= 24 && bytes.toString('hex', 0, 3) === 'ffd8ff' &&
      bytes.readUInt16BE(bytes.length - 2) === 0xffd9) {
    let frame = false;
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
      const marker = bytes[at + 1], length = bytes.readUInt16BE(at + 2);
      if (length < 2 || at + 2 + length >= bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8 &&
          bytes.readUInt16BE(at + 5) > 0 && bytes.readUInt16BE(at + 7) > 0) frame = true;
      if (marker === 0xda) return frame && length >= 6 ? 'jpg' : null;
      at += 2 + length;
    }
  }
  if (bytes.length >= 26 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('latin1', 8, 12) === 'WEBP') {
    let at = 12, pixels = false;
    while (at + 8 <= bytes.length) {
      const type = bytes.toString('latin1', at, at + 4), length = bytes.readUInt32LE(at + 4);
      if ((type === 'VP8 ' || type === 'VP8L') && length > 4) pixels = true;
      at += 8 + length + (length % 2);
    }
    if (pixels && at === bytes.length) return 'webp';
  }
  return null;
}
async function bytesFrom(file) {
  const source = await within(file.path(), 60000);
  requireThat(source && (await lstat(source)).isFile(), 'OUTPUT_INVALID');
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size } = await handle.stat();
    requireThat(size > 0 && size <= maxBytes, 'OUTPUT_INVALID');
    const bytes = Buffer.alloc(size + 1);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    requireThat(at === size, 'OUTPUT_INVALID');
    return bytes.subarray(0, size);
  } finally { await handle.close(); }
}

async function originalBytes(page, editor, detail) {
  requireThat(await page.locator(menu).count() === 0, 'LOW_CONFIDENCE');
  await click(page, page.locator(header), editor, detail);
  const panel = page.locator(menu);
  await panel.waitFor({ state: 'visible', timeout });
  const option = panel.locator('button[role=menuitem]').and(
    panel.getByRole('menuitem', { name: original, exact: true }));
  requireThat(await option.count() === 1, 'NOT_SUPPORTED');
  const seen = [];
  let notify;
  const first = new Promise(resolve => { notify = resolve; });
  const record = file => { seen.push(file); notify(file); };
  page.on('download', record);
  try {
    await click(page, option, editor, detail);
    const file = await within(first, 30000);
    const prefix = 'blob:https://flow.google.com/';
    requireThat(seen.length === 1 && file.page() === page && file.url().startsWith(prefix) &&
      uuid.test(file.url().slice(prefix.length)), 'DOWNLOAD_FAILED');
    const bytes = await bytesFrom(file);
    requireThat(seen.length === 1 && page.url() === editor && await detail.evaluate(d => d.valid()));
    const ext = format(bytes);
    requireThat(ext, 'OUTPUT_INVALID');
    return { bytes, ext };
  } catch (error) {
    await Promise.all(seen.map(file => file.cancel().catch(() => {})));
    throw error instanceof ResultError ? error : new ResultError('DOWNLOAD_FAILED');
  } finally { page.off('download', record); }
}

async function checkDirectory(dir) {
  requireThat(typeof dir === 'string' && isAbsolute(dir) && resolve(dir) === dir &&
    !dir.startsWith('\\\\') && await realpath(dir) === dir &&
    (await lstat(dir)).isDirectory(), 'OUTPUT_INVALID');
}

// The caller creates and confines the per-job directory. Never take the filename
// (or an extension) from the page. A successful result is internal to the controller.
export async function downloadFlowWebOriginal(page, targetUrl, mediaId, promptDigest, outputDir) {
  try {
    await checkDirectory(outputDir);
    const { bytes, ext } = await withResult(page, targetUrl, mediaId, promptDigest, false,
      (editor, detail) => originalBytes(page, editor, detail));
    await checkDirectory(outputDir);
    const path = join(outputDir, 'flow-' + randomUUID() + '.' + ext);
    const out = await open(path, 'wx', 0o600);
    try {
      try { await out.writeFile(bytes); } finally { await out.close(); }
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
    return { path, bytes: bytes.length };
  } catch (error) {
    throw error instanceof ResultError ? error : new ResultError('OUTPUT_INVALID');
  }
}
