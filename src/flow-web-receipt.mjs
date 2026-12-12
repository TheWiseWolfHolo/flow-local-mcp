// Observe public, rendered Flow UI only. A pending card is not a media ID or proof of a debit.
import { setTimeout as sleep } from 'node:timers/promises';
import { verifyFlowWebResult } from './flow-web-result.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const validIds = ids => Array.isArray(ids) && ids.length <= 128 &&
  ids.every(id => typeof id === 'string' && uuid.test(id)) &&
  new Set(ids.map(id => id.toLowerCase())).size === ids.length;

// Serialized as a single renderer function. The click guard and both kinds of
// snapshot must agree on exactly which gallery is safe to use. No raw DOM,
// prompt, title or thumbnail URL leaves the renderer.
export function bindFlowWebBaseline({ targetUrl, baseline, snapshot = false, promptDigest, firstTile = false }) {
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const visible = el => el.isConnected && el.getClientRects().length > 0 &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const fits = (el, bounds) => {
    const r = el.getBoundingClientRect();
    return visible(el) && r.width > 0 && r.height > 0 &&
      r.top >= bounds.top - 1 && r.left >= bounds.left - 1 &&
      r.bottom <= bounds.bottom + 1 && r.right <= bounds.right + 1;
  };
  const screen = () => ({ top: 0, left: 0, bottom: innerHeight, right: innerWidth });
  const uncertain = { state: 'ambiguous' }, loading = { state: 'waiting' };
  const problem = reason => ({ state: 'ambiguous', reason });
  const bounds = problem('GALLERY_BOUNDS');
  const media = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const projectPattern = /^https:\/\/flow\.google\.com\/project\/([\da-f-]+)\/?$/;
  const projectId = typeof targetUrl === 'string' && targetUrl.match(projectPattern)?.[1];
  const card = 'flow-grid-tile-container', grid = 'cdk-virtual-scroll-viewport.tiles-container';
  const image = 'flow-image-tile img.image[data-media-id]';
  const controls = 'flow-prompt-box,[contenteditable],[role=textbox],input,textarea,button,a,select,[role=button]';

  const emptyText = 'Start creating or drop media';
  // A draft or a generated card can literally contain the blank-state message.
  function emptyMarker(root) {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let count = 0, node;
    while ((node = nodes.nextNode())) {
      const el = node.parentElement;
      if (node.data.trim() === emptyText &&
          !el.closest(controls + ',' + card) && fits(el, screen())) count++;
    }
    return count;
  }

  function projectMarker(root, viewport) {
    const marks = all('div.empty-project-message > span.empty-project-text', root);
    const mark = marks[0];
    return marks.length === 1 && all('.empty-project-message', root).length === 1 &&
      !viewport.contains(mark) && !mark.closest(controls + ',' + card) &&
      mark.textContent.trim() === emptyText && fits(mark, screen());
  }

  // An empty Flow project can reserve space for the composer under a one-pixel
  // CDK viewport. The spacer is not evidence of a row only in this exact DOM.
  function collapsedEmpty(viewport, box) {
    const inert = el => [...el.childNodes].every(n =>
      n.nodeType === 8 || (n.nodeType === 3 && !n.data.trim()));
    const [wrapper, spacer] = viewport.children;
    if (viewport.children.length !== 2 || !wrapper.matches('div.cdk-virtual-scroll-content-wrapper') ||
        !spacer.matches('div.cdk-virtual-scroll-spacer') || !inert(spacer) ||
        getComputedStyle(wrapper).position !== 'absolute' || getComputedStyle(spacer).position !== 'static' ||
        spacer.offsetHeight !== 1 || viewport.innerText.trim()) return false;
    const [rows, footer] = wrapper.children;
    if (wrapper.children.length !== 2 || !rows.matches('div.virtual-scroll-container') ||
        !footer.matches('div.tile-view-footer') || !inert(rows) || !inert(footer) ||
        getComputedStyle(rows).position !== 'static' || getComputedStyle(footer).position !== 'static') return false;
    const w = wrapper.getBoundingClientRect(), s = spacer.getBoundingClientRect();
    const r = rows.getBoundingClientRect(), f = footer.getBoundingClientRect();
    const near = (a, b) => Math.abs(a - b) <= 1;
    return box.height === 1 && s.height === 1 && r.height === 0 && f.height > 1 &&
      [w, s, r, f].every(rect => near(rect.top, box.top) && near(rect.left, box.left) && near(rect.right, box.right)) &&
      near(f.bottom, w.bottom) &&
      near(w.height, viewport.scrollHeight) && near(f.height, viewport.scrollHeight);
  }

  // On Flow the CDK spacer measures the *media rows*, but the absolute content
  // wrapper also reserves room below them for the floating composer. Only allow
  // excess scroll height if this exact empty footer accounts for all of it.
  // null: unrecognized structure (never retryable); false: dimensions disagree
  // on a recognizable layout (possibly transient, never proof).
  function footerOnlyOverflow(viewport, cards, box) {
    const [wrapper, spacer] = viewport.children;
    if (!cards.length || viewport.children.length !== 2 ||
        !wrapper.matches('div.cdk-virtual-scroll-content-wrapper') ||
        !spacer.matches('div.cdk-virtual-scroll-spacer') || spacer.childElementCount ||
        getComputedStyle(wrapper).position !== 'absolute' || getComputedStyle(spacer).position !== 'static')
      return null;
    const [rows, footer] = wrapper.children;
    if (wrapper.children.length !== 2 || !rows.matches('div.virtual-scroll-container') ||
        !footer.matches('div.tile-view-footer') || !cards.every(el => rows.contains(el)) ||
        footer.querySelector(card + ',[data-media-id],img,video,audio,canvas,button,a,[role=button],[role=group]') ||
        !fits(rows, box)) return null;
    const rendered = all('.tile-row.virtual-item-container', rows);
    if (!rendered.length || !cards.every(el => rendered.some(row => row.contains(el)))) return null;
    const near = (a, b) => Math.abs(a - b) <= 1;
    const w = wrapper.getBoundingClientRect(), s = spacer.getBoundingClientRect();
    const r = rows.getBoundingClientRect(), f = footer.getBoundingClientRect();
    if (!near(w.top, box.top) || !near(s.top, box.top) || !near(r.top, box.top) ||
        !near(s.bottom, r.bottom) || !near(r.bottom, f.top) || !near(f.bottom, w.bottom) ||
        !near(w.height, viewport.scrollHeight) || !near(s.height + f.height, viewport.scrollHeight))
      return false;
    let bottom = r.top;
    for (const row of rendered) {
      const rect = row.getBoundingClientRect();
      if (!near(rect.top, bottom) || !fits(row, r) || !row.querySelector(card)) return false;
      bottom = rect.bottom;
    }
    return near(bottom, r.bottom);
  }

  function read() {
    if (!media.test(projectId) || location.href !== targetUrl) return { state: 'wrong' };
    const projects = all('flow-project-page'), root = projects[0];
    if (!root) return loading;
    if (projects.length !== 1 || document.querySelector('flow-editor-header,flow-expandable-prompt .prompt-text'))
      return uncertain;
    const grids = all(grid), viewport = grids[0];
    if (grids.length > 1 || (viewport && !root.contains(viewport))) return uncertain;
    if (document.readyState === 'loading' || root.matches('[aria-busy=true]') ||
        viewport?.matches('[aria-busy=true]') ||
        all('[role=progressbar],mat-spinner,mat-progress-spinner', root)
          .some(el => !el.closest('flow-pending-tile,flow-prompt-box') && visible(el))) return loading;
    const cards = all(card);
    if (cards.length > 128 || cards.some(el => !viewport?.contains(el) || !el.matches('[role=group]')))
      return uncertain;
    // Account for orphaned, unsupported and partially recycled Flow tiles too.
    for (const el of all('*', root)) {
      if (/^flow-.*-tile$/.test(el.localName) &&
          (!el.matches('flow-pending-tile,flow-image-tile') || !el.closest(card))) return problem('UNSUPPORTED_TILE');
    }
    let settling = false, collapsed = false;
    if (viewport) {
      const box = viewport.getBoundingClientRect();
      const spacers = all('.cdk-virtual-scroll-spacer', viewport);
      const wrappers = all('.cdk-virtual-scroll-content-wrapper', viewport);
      const rows = all('.tile-row', viewport);
      // CDK renders only a window of long galleries. Never scroll, infer a
      // missing prefix from an offset or accept just the currently visible row.
      collapsed = !cards.length && viewport.clientHeight === 1 && viewport.classList.contains('is-empty');
      if (!fits(viewport, screen()) || !viewport.clientHeight || !viewport.clientWidth ||
          (collapsed && !collapsedEmpty(viewport, box)) ||
          viewport.scrollTop || viewport.scrollLeft ||
          viewport.scrollWidth > viewport.clientWidth + 1 ||
          spacers.length > 1 || wrappers.length > 1 ||
          (viewport.hasAttribute('aria-rowcount') && Number(viewport.getAttribute('aria-rowcount')) !== rows.length) ||
          spacers.some(s => s.offsetHeight > viewport.clientHeight + 1 || s.offsetWidth > viewport.clientWidth + 1 ||
            (!cards.length && s.offsetHeight > 0 && !collapsed)) ||
          wrappers.some(w => {
            const transform = getComputedStyle(w).transform;
            return (transform !== 'none' && !new DOMMatrixReadOnly(transform).isIdentity) ||
              cards.some(el => !w.contains(el));
          }) ||
          all('[role=group]', viewport).some(el => !el.matches(card) && !el.closest(card)) ||
          rows.some(row => !row.querySelector(card)) ||
          all('[data-media-id],img,video,canvas', viewport).some(el => !el.closest(card))) return bounds;
      // Keep dispatch strict. Only the observer may continue examining a
      // single animating pending tile, to distinguish a wait from a conflict.
      const measured = collapsed || viewport.scrollHeight <= viewport.clientHeight + 1 ||
        footerOnlyOverflow(viewport, cards, box);
      const clipped = cards.filter(el => !fits(el, box));
      if (measured === null || clipped.some(el => !el.querySelector('flow-pending-tile'))) return bounds;
      settling = !measured || !!clipped.length;
      if (settling && (!snapshot || !promptDigest || all('flow-pending-tile', viewport).length !== 1)) return bounds;
    }
    const markers = emptyMarker(root);
    if (!cards.length) {
      if (!markers) return loading;
      if (collapsed && !projectMarker(root, viewport)) return bounds;
      if (root.querySelector('cdk-virtual-scroll-viewport:not(.tiles-container)') ||
          (viewport && !['', emptyText].includes(viewport.innerText.trim()))) return uncertain;
      const composers = all('flow-prompt-box', root);
      return markers === 1 && composers.length === 1 && visible(composers[0])
        ? { state: 'ready', ids: [] } : uncertain;
    }
    if (markers) {
      // The first pending tile can mount before the empty message disappears.
      // Keep all identity and geometry checks. No baseline, click authorization
      // or receipt can be obtained from this overlapping state.
      if (!snapshot || !promptDigest || !firstTile || markers !== 1 || !projectMarker(root, viewport) ||
          cards.length !== 1 || !cards[0].querySelector('flow-pending-tile')) return uncertain;
      settling = true;
    }
    const ids = [], seen = new Set();
    let pending;
    for (const [index, tile] of cards.entries()) {
      if (tile.querySelector(card) ||
          (tile.hasAttribute('aria-setsize') && Number(tile.getAttribute('aria-setsize')) !== cards.length) ||
          (tile.hasAttribute('aria-posinset') && Number(tile.getAttribute('aria-posinset')) !== index + 1))
        return uncertain;
      const images = all('flow-image-tile', tile), progress = all('flow-pending-tile', tile);
      if (images.length + progress.length !== 1 || tile.querySelector('video,canvas')) return problem('UNSUPPORTED_TILE');
      if (progress.length) {
        const node = progress[0];
        if (pending) return problem('COMPETING_TILES');
        if (!visible(node) || tile.querySelector('[data-media-id]')) return problem('UNSUPPORTED_TILE');
        const labels = [tile, node].filter(el => !el.hasAttribute('aria-labelledby'))
          .map(el => el.getAttribute('aria-label'));
        // innerText can include aria-hidden or transparent descendants.
        const explicit = all('.prompt-text', node);
        const texts = (explicit.length ? explicit : [node]).filter(el =>
          visible(el) && !el.closest(controls) && !el.querySelector(controls) &&
          all('*', el).every(child => !child.textContent || visible(child))).map(el => el.innerText);
        const echoes = [...new Set([...labels, ...texts].filter(t => t && t.length <= 10000))];
        if (echoes.length > 1 && (explicit.length || settling)) return problem('PENDING_ECHO_MISMATCH');
        pending = { node, echoes, settling };
        continue;
      }
      const matches = all(image, tile), img = matches[0];
      if (matches.length !== 1 || all('img.image,[data-media-id]', tile).length !== 1) return problem('MEDIA_ID_INVALID');
      const id = img.dataset.mediaId;
      if (!media.test(id) || seen.has(id.toLowerCase())) return problem('MEDIA_ID_INVALID');
      if (!img.complete) return settling ? bounds : loading;
      if (!img.naturalWidth || !fits(img, viewport.getBoundingClientRect())) return uncertain;
      seen.add(id.toLowerCase());
      ids.push(id);
    }
    return pending ? { state: 'pending', ids, ...pending } : { state: 'ready', ids };
  }

  // page.evaluateHandle returns this closure to the composer's trusted-event guard.
  if (!snapshot) return () => {
    const now = read();
    return now.state === 'ready' && Array.isArray(baseline) && now.ids.length === baseline.length &&
      now.ids.every(id => baseline.includes(id));
  };
  async function observe() {
    const result = read();
    if (result.state !== 'pending') return result;
    if (!promptDigest) return uncertain;
    if (!result.echoes.length) return result.settling ? bounds : { state: 'pending', ids: result.ids, echo: false };
    const hashes = await Promise.all(result.echoes.map(async text => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    }));
    if (!hashes.includes(promptDigest)) return problem('PENDING_ECHO_MISMATCH');
    const current = read();
    if (current.state === 'wrong' || current.state === 'ambiguous') return current;
    // The first tile can finish during the digest. Route that fresh snapshot
    // through normal editor verification, never accept it from the old echo.
    if (firstTile && !result.ids.length && current.state === 'ready' && current.ids.length === 1)
      return current;
    if (current.state !== 'pending' || result.node !== current.node)
      return result.settling || current.settling ? bounds : loading;
    if (result.ids.length !== current.ids.length || result.ids.some(id => !current.ids.includes(id)))
      return problem('BASELINE_CHANGED');
    if (!hashes.some((hash, i) => hash === promptDigest && current.echoes.includes(result.echoes[i])))
      return problem('PENDING_ECHO_MISMATCH');
    return { state: 'pending', ids: current.ids, echo: true, settling: result.settling || current.settling };
  }
  return observe();
}

async function snapshot(page, targetUrl, promptDigest, firstTile = false) {
  if (page.url() !== targetUrl) return { state: 'wrong' };
  const result = await page.evaluate(bindFlowWebBaseline, { targetUrl, snapshot: true, promptDigest, firstTile });
  return page.url() === targetUrl ? result : { state: 'wrong' };
}

export async function readFlowWebBaseline(page, targetUrl, { waitMs = 0 } = {}) {
  // Only opt-in cold reads may wait for rendering. Never retry a conflict or
  // an observation failure, and keep the default dispatch checks single-shot.
  const deadline = performance.now() + (Number.isSafeInteger(waitMs) ? Math.min(waitMs, 30000) : 0);
  let result;
  do {
    result = await snapshot(page, targetUrl).catch(() => null);
    const remaining = deadline - performance.now();
    if (result?.state !== 'waiting' || remaining <= 0) break;
    await sleep(Math.min(100, remaining));
  } while (performance.now() < deadline);
  if (result?.state === 'ready' && validIds(result.ids)) return result.ids;
  const code = result?.state === 'wrong' ? 'WRONG_PROJECT' : 'LOW_CONFIDENCE';
  throw Object.assign(new Error(code), { code });
}

const reasons = new Set(['GALLERY_STRUCTURE', 'GALLERY_BOUNDS', 'UNSUPPORTED_TILE',
  'COMPETING_TILES', 'BASELINE_CHANGED', 'PENDING_ECHO_MISMATCH', 'MEDIA_ID_INVALID']);
const ambiguous = reason => ({ state: 'ambiguous', reason });
const waiting = reason => ({ state: 'waiting', reason });

export async function observeFlowWebJob(page, targetUrl, baseline, { promptDigest, cardId } = {}) {
  if (!validIds(baseline) || typeof promptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(promptDigest) ||
      (cardId != null && !validIds([...baseline, cardId]))) return ambiguous('INVALID_EVIDENCE');
  let phase = 'OBSERVE_FAILED';
  try {
    const result = await snapshot(page, targetUrl, promptDigest, !baseline.length && cardId == null);
    if (result.state === 'wrong') return ambiguous('WRONG_PROJECT');
    if (result.state === 'waiting') return waiting('RENDERING');
    if (result.state === 'ambiguous')
      return ambiguous(reasons.has(result.reason) ? result.reason : 'GALLERY_STRUCTURE');
    if (!validIds(result.ids)) return ambiguous('MEDIA_ID_INVALID');
    if (!baseline.every(id => result.ids.includes(id))) return ambiguous('BASELINE_CHANGED');
    const fresh = result.ids.filter(id => !baseline.includes(id));
    if (result.state === 'pending') {
      if (fresh.length) return ambiguous('COMPETING_TILES');
      if (cardId != null) return ambiguous('PIN_MISMATCH');
      if (result.echo !== true) return waiting('PENDING_ECHO_MISSING');
      if (result.settling) return waiting('LAYOUT_SETTLING');
      return { state: 'pending', accepted: true };
    }
    if (result.state !== 'ready') return ambiguous('GALLERY_STRUCTURE');
    if (fresh.length > 1) return ambiguous('COMPETING_TILES');
    if (!fresh.length) return waiting('NO_NEW_TILE');
    const [id] = fresh;
    if (cardId != null && cardId !== id) return ambiguous('PIN_MISMATCH');

    // An image may finish before the first poll. Titles are not evidence. Only
    // the exact media's same-project editor can prove the original prompt.
    phase = 'DETAIL_UNVERIFIED';
    const verified = await verifyFlowWebResult(page, targetUrl, id, promptDigest);
    phase = 'RESTORE_CHANGED';
    const restored = await snapshot(page, targetUrl);
    if (restored.state === 'wrong') return ambiguous('WRONG_PROJECT');
    if (restored.state === 'waiting') return waiting('RESTORING');
    if (restored.state !== 'ready' || restored.ids.length !== result.ids.length ||
        !result.ids.every(key => restored.ids.includes(key))) return ambiguous(phase);
    return { ...verified, accepted: true };
  } catch (error) {
    // Playwright errors may contain signed URLs, project text or the prompt.
    return ambiguous(error?.code === 'WRONG_PROJECT' ? 'WRONG_PROJECT' : phase);
  }
}
