// Observe public, rendered Flow UI only. A pending card is not a media ID or proof of a debit.
import { verifyFlowWebResult } from './flow-web-result.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const validIds = ids => Array.isArray(ids) && ids.length <= 128 &&
  ids.every(id => typeof id === 'string' && uuid.test(id)) &&
  new Set(ids.map(id => id.toLowerCase())).size === ids.length;

// Serialized as a single renderer function. The click guard and both kinds of
// snapshot must agree on exactly which gallery is safe to use. No raw DOM,
// prompt, title or thumbnail URL leaves the renderer.
export function bindFlowWebBaseline({ targetUrl, baseline, snapshot = false, promptDigest }) {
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

  // On Flow the CDK spacer measures the *media rows*, but the absolute content
  // wrapper also reserves room below them for the floating composer. Only allow
  // excess scroll height if this exact empty footer accounts for all of it.
  function footerOnlyOverflow(viewport, cards, box) {
    const [wrapper, spacer] = viewport.children;
    if (!cards.length || viewport.children.length !== 2 ||
        !wrapper.matches('div.cdk-virtual-scroll-content-wrapper') ||
        !spacer.matches('div.cdk-virtual-scroll-spacer') || spacer.childElementCount ||
        getComputedStyle(wrapper).position !== 'absolute' || getComputedStyle(spacer).position !== 'static')
      return false;
    const [rows, footer] = wrapper.children;
    if (wrapper.children.length !== 2 || !rows.matches('div.virtual-scroll-container') ||
        !footer.matches('div.tile-view-footer') || !cards.every(el => rows.contains(el)) ||
        footer.querySelector(card + ',[data-media-id],img,video,audio,canvas,button,a,[role=button],[role=group]') ||
        !fits(rows, box)) return false;
    const near = (a, b) => Math.abs(a - b) <= 1;
    const w = wrapper.getBoundingClientRect(), s = spacer.getBoundingClientRect();
    const r = rows.getBoundingClientRect(), f = footer.getBoundingClientRect();
    if (!near(w.top, box.top) || !near(s.top, box.top) || !near(r.top, box.top) ||
        !near(s.bottom, r.bottom) || !near(r.bottom, f.top) || !near(f.bottom, w.bottom) ||
        !near(w.height, viewport.scrollHeight) || !near(s.height + f.height, viewport.scrollHeight))
      return false;
    let bottom = r.top;
    const rendered = all('.tile-row.virtual-item-container', rows);
    for (const row of rendered) {
      const rect = row.getBoundingClientRect();
      if (!near(rect.top, bottom) || !fits(row, r) || !row.querySelector(card)) return false;
      bottom = rect.bottom;
    }
    return near(bottom, r.bottom) && cards.every(el => rendered.some(row => row.contains(el)));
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
          (!el.matches('flow-pending-tile,flow-image-tile') || !el.closest(card))) return uncertain;
    }
    if (viewport) {
      const box = viewport.getBoundingClientRect();
      const spacers = all('.cdk-virtual-scroll-spacer', viewport);
      const wrappers = all('.cdk-virtual-scroll-content-wrapper', viewport);
      const rows = all('.tile-row', viewport);
      // CDK renders only a window of long galleries. Never scroll, infer a
      // missing prefix from an offset or accept just the currently visible row.
      if (!fits(viewport, screen()) || !viewport.clientHeight || !viewport.clientWidth ||
          viewport.scrollTop || viewport.scrollLeft ||
          viewport.scrollWidth > viewport.clientWidth + 1 ||
          (viewport.scrollHeight > viewport.clientHeight + 1 && !footerOnlyOverflow(viewport, cards, box)) ||
          spacers.length > 1 || wrappers.length > 1 ||
          (viewport.hasAttribute('aria-rowcount') && Number(viewport.getAttribute('aria-rowcount')) !== rows.length) ||
          spacers.some(s => s.offsetHeight > viewport.clientHeight + 1 || s.offsetWidth > viewport.clientWidth + 1 ||
            (!cards.length && s.offsetHeight > 0)) ||
          wrappers.some(w => {
            const transform = getComputedStyle(w).transform;
            return (transform !== 'none' && !new DOMMatrixReadOnly(transform).isIdentity) ||
              cards.some(el => !w.contains(el));
          }) ||
          all('[role=group]', viewport).some(el => !el.matches(card) && !el.closest(card)) ||
          rows.some(row => !row.querySelector(card)) ||
          all('[data-media-id],img,video,canvas', viewport).some(el => !el.closest(card)) ||
          cards.some(el => !fits(el, box))) return uncertain;
    }
    const markers = emptyMarker(root);
    if (!cards.length) {
      if (!markers) return loading;
      if (root.querySelector('cdk-virtual-scroll-viewport:not(.tiles-container)') ||
          (viewport && !['', emptyText].includes(viewport.innerText.trim()))) return uncertain;
      const composers = all('flow-prompt-box', root);
      return markers === 1 && composers.length === 1 && visible(composers[0])
        ? { state: 'ready', ids: [] } : uncertain;
    }
    if (markers) return uncertain;
    const ids = [], seen = new Set();
    let pending;
    for (const [index, tile] of cards.entries()) {
      if (tile.querySelector(card) ||
          (tile.hasAttribute('aria-setsize') && Number(tile.getAttribute('aria-setsize')) !== cards.length) ||
          (tile.hasAttribute('aria-posinset') && Number(tile.getAttribute('aria-posinset')) !== index + 1))
        return uncertain;
      const images = all('flow-image-tile', tile), progress = all('flow-pending-tile', tile);
      if (images.length + progress.length !== 1 || tile.querySelector('video,canvas')) return uncertain;
      if (progress.length) {
        const node = progress[0];
        if (pending || !visible(node) || tile.querySelector('[data-media-id]')) return uncertain;
        const labels = [tile, node].filter(el => !el.hasAttribute('aria-labelledby'))
          .map(el => el.getAttribute('aria-label'));
        // innerText can include aria-hidden or transparent descendants.
        const texts = [node, ...all('.prompt-text', node)].filter(el =>
          visible(el) && !el.closest(controls) && !el.querySelector(controls) &&
          all('*', el).every(child => !child.textContent || visible(child))).map(el => el.innerText);
        const echoes = [...new Set([...labels, ...texts].filter(t => t && t.length <= 10000))];
        pending = { node, echoes };
        continue;
      }
      const matches = all(image, tile), img = matches[0];
      if (matches.length !== 1 || all('img.image,[data-media-id]', tile).length !== 1) return uncertain;
      const id = img.dataset.mediaId;
      if (!media.test(id) || seen.has(id.toLowerCase())) return uncertain;
      if (!img.complete) return loading;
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
    if (!result.echoes.length) return loading;
    const hashes = await Promise.all(result.echoes.map(async text => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    }));
    const current = read();
    if (current.state !== 'pending' || result.node !== current.node) return loading;
    if (result.ids.length !== current.ids.length || result.ids.some(id => !current.ids.includes(id)) ||
        !hashes.some((hash, i) => hash === promptDigest && current.echoes.includes(result.echoes[i])))
      return uncertain;
    return { state: 'pending', ids: current.ids };
  }
  return observe();
}

async function snapshot(page, targetUrl, promptDigest) {
  if (page.url() !== targetUrl) return { state: 'wrong' };
  const result = await page.evaluate(bindFlowWebBaseline, { targetUrl, snapshot: true, promptDigest });
  return page.url() === targetUrl ? result : { state: 'wrong' };
}

export async function readFlowWebBaseline(page, targetUrl) {
  const result = await snapshot(page, targetUrl).catch(() => null);
  if (result?.state === 'ready' && validIds(result.ids)) return result.ids;
  const code = result?.state === 'wrong' ? 'WRONG_PROJECT' : 'LOW_CONFIDENCE';
  throw Object.assign(new Error(code), { code });
}

export async function observeFlowWebJob(page, targetUrl, baseline, { promptDigest, cardId } = {}) {
  const ambiguous = { state: 'ambiguous' }, waiting = { state: 'waiting' };
  if (!validIds(baseline) || typeof promptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(promptDigest) ||
      (cardId != null && !validIds([...baseline, cardId]))) return ambiguous;
  try {
    const result = await snapshot(page, targetUrl, promptDigest);
    if (result.state === 'waiting') return waiting;
    if (!validIds(result.ids) || !baseline.every(id => result.ids.includes(id))) return ambiguous;
    const fresh = result.ids.filter(id => !baseline.includes(id));
    if (result.state === 'pending')
      return fresh.length || cardId != null ? ambiguous : { state: 'pending', accepted: true };
    if (result.state !== 'ready' || fresh.length > 1) return ambiguous;
    if (!fresh.length) return waiting;
    const [id] = fresh;
    if (cardId != null && cardId !== id) return ambiguous;

    // An image may finish before the first poll. Titles are not evidence. Only
    // the exact media's same-project editor can prove the original prompt.
    const verified = await verifyFlowWebResult(page, targetUrl, id, promptDigest);
    const restored = await snapshot(page, targetUrl);
    if (restored.state === 'waiting') return waiting;
    if (restored.state !== 'ready' || restored.ids.length !== result.ids.length ||
        !result.ids.every(key => restored.ids.includes(key))) return ambiguous;
    return { ...verified, accepted: true };
  } catch {
    // Playwright errors may contain signed URLs, project text or the prompt.
    return ambiguous;
  }
}
