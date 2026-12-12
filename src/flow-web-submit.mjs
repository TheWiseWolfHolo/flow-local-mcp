// One narrow, standard-mode, text-only Flow composer. The controller owns
// approval, budget reservation, result correlation and recovery after dispatch.
import { readFlowWebSettings } from './flow-web-settings.mjs';

const pending = new WeakMap();
const busy = new WeakSet();
class ComposerError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function check(ok, code = 'UI_CHANGED') {
  if (!ok) throw new ComposerError(code);
}
function request(page, targetUrl, spec) {
  check(typeof targetUrl === 'string' &&
    /^https:\/\/flow\.google\.com\/project\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/?$/i.test(targetUrl) &&
    page.url() === targetUrl, 'WRONG_PROJECT');
  check(spec?.kind === 'image' && spec.model === 'Nano Banana 3' && spec.resolution === '1K' &&
    spec.durationSeconds === undefined && (spec.outputCount === undefined || spec.outputCount === 1) &&
    (spec.references === undefined || (Array.isArray(spec.references) && !spec.references.length)), 'NOT_SUPPORTED');
  check(spec.maxCredits === 0, 'CREDIT_LIMIT');
  check(typeof spec.prompt === 'string' && spec.prompt.trim() && spec.prompt.length <= 10000 &&
    !spec.prompt.includes('\x00') && (spec.aspectRatio === undefined ||
    (typeof spec.aspectRatio === 'string' && /^\d{1,2}:\d{1,2}$/.test(spec.aspectRatio))), 'BAD_REQUEST');
  return { targetUrl, prompt: spec.prompt, aspectRatio: spec.aspectRatio };
}

// Runs entirely in the renderer. Keep actual node identities, not a selector
// that could silently resolve to replacement controls during an animation.
function bindComposer({ targetUrl, prompt, aspectRatio, previous, validateBaseline }) {
  const visible = el => !!el && el.isConnected && el.getClientRects().length > 0 &&
    !el.closest('[inert],[hidden],[aria-hidden="true"]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const one = (selector, root = document) => {
    const nodes = root.querySelectorAll(selector);
    return nodes.length === 1 && visible(nodes[0]) ? nodes[0] : null;
  };
  const enabled = el => el && !el.matches(':disabled') && !el.closest('[aria-disabled="true"]');
  const box = one('flow-prompt-box');
  if (!box) return { issue: 'UI_CHANGED' };
  const promptSelector = '[role="textbox"][contenteditable="true"]';
  const agentSelector = 'flow-agent-mode-switch button';
  const triggerSelector = 'button.settings-trigger-button[aria-label="Settings trigger"]';
  const submitSelector = 'flow-generate-icon-button button';
  const editor = one(promptSelector, box), agent = one(agentSelector, box);
  const trigger = one(triggerSelector, box), submit = one(submitSelector, box);
  if (!editor || !agent || !trigger || !submit) return { issue: 'UI_CHANGED' };
  const chip = trigger.innerText;
  const aspect = chip.trim() === '🍌 Nano Banana 3\ncrop_16_9\nx1' ? '16:9' : null;
  const epoch = performance.timeOrigin;
  if (!aspect || (aspectRatio && aspectRatio !== aspect) ||
      (previous && (previous.chip !== chip || previous.epoch !== epoch))) return { issue: 'UI_CHANGED' };
  const overlay = '.cdk-overlay-pane flow-prompt-box-settings.settings-content-overlay';
  const empty = !editor.textContent && !editor.innerText.trim();
  function inspect(expectEmpty, allowSettings = false) {
    if (location.href !== targetUrl) return 'WRONG_PROJECT';
    if ([...document.querySelectorAll('input[type=password]')].some(visible)) return 'LOGIN_REQUIRED';
    if ([...document.querySelectorAll('iframe[src*="/recaptcha/"][src*="/bframe"]')].some(visible)) return 'CHALLENGE_REQUIRED';
    if (one('flow-prompt-box') !== box || one(promptSelector, box) !== editor || !editor.isContentEditable ||
        !enabled(editor) || one(agentSelector, box) !== agent || !agent.matches('[aria-label="Flow Agent"][aria-pressed="false"]') ||
        one(triggerSelector, box) !== trigger || !enabled(trigger) || trigger.innerText !== chip ||
        (trigger.form && trigger.type !== 'button') || trigger.closest('a[href]') ||
        one(submitSelector) !== submit || one('button[aria-label="Start generation"]') !== submit ||
        submit === trigger || submit === agent || submit.closest('a[href]') ||
        (!allowSettings && document.querySelector('flow-prompt-box-settings')) ||
        [...document.querySelectorAll('[role=dialog],[aria-modal=true]')].some(el =>
          visible(el) && !(allowSettings && (el.matches(overlay) || el.querySelector(overlay))))) return 'UI_CHANGED';
    if (box.querySelector('img,video,audio,canvas,flow-reference-image,flow-reference-chip,[data-reference-id],[data-media-id],.reference-chip') ||
        [...box.querySelectorAll('input[type=file]')].some(el => el.files.length) ||
        editor.querySelector('[contenteditable=false],[hidden],[aria-hidden=true],a,button,[data-mention]') ||
        (expectEmpty ? editor.textContent || editor.innerText.trim() : editor.innerText !== prompt)) return 'CONFLICT';
    return null;
  }
  const issue = inspect(!previous && empty);
  if (issue) return { issue };

  // The collapsed chip omits resolution and price. Cross-check both *at the
  // closing click* as well as in readFlowWebSettings, then allow no intervening
  // interactions before submit. This is a UI quote, not a server price lock.
  function closingQuote() {
    const pane = one(overlay);
    if (!pane) return false;
    const selected = name => one('flow-toggles[aria-label="' + name + '"] button[role=radio][aria-checked=true] .toggle-text', pane)?.innerText.trim();
    const model = one('button[aria-label="Select model family"]', pane)?.innerText.trim().split(/\s*\n\s*/)[0];
    return selected('Mode') === 'Image' && selected('Image resolution')?.toUpperCase() === '1K' &&
      selected('Output count') === 'x1' && /^(?:🍌\s*)?Nano Banana 3$/u.test(model) &&
      one('button[aria-label^="Aspect ratio:"]', pane)?.getAttribute('aria-label')?.replace(/^Aspect ratio:\s*/, '') === aspect &&
      /^0 (?:AI )?credits?$/i.test(one('a[href*="g1_ai_credit_menu"]', pane)?.innerText.trim());
  }

  let filling = !previous && empty, toggles = 0, quotedAt = -Infinity;
  let blocked = false, armed = false, clicked = false;
  const baselineOkay = () => validateBaseline === undefined ||
    (typeof validateBaseline === 'function' && validateBaseline() === true);
  function guard(event) {
    let allow = false;
    try {
      const path = event.composedPath();
      if (!blocked && !clicked && event.type === 'beforeinput') {
        allow = filling && path.includes(editor) && !inspect(true);
      } else if (!blocked && !clicked && !filling && !inspect(false, !armed)) {
        if (armed) {
          allow = event.isTrusted && path.includes(submit) && enabled(submit) &&
            performance.now() - quotedAt < 2000 && baselineOkay();
          if (allow && event.type === 'click') clicked = true;
        } else {
          allow = event.isTrusted && path.includes(trigger) && !path.includes(submit) && toggles < 2;
          if (allow && event.type === 'click' && ++toggles === 2 && closingQuote()) quotedAt = performance.now();
        }
      }
    } catch { allow = false; }
    if (allow) return;
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const events = ['beforeinput', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const type of events) window.addEventListener(type, guard, true);
  function disarm() {
    for (const type of events) window.removeEventListener(type, guard, true);
    return clicked && !blocked;
  }
  return {
    editor, submit, empty, disarm,
    onlySettingsClicks() {
      return !armed && !clicked && !blocked && toggles === 2 && !document.querySelector('flow-prompt-box-settings');
    },
    ready() {
      filling = false;
      return !blocked && !inspect(false);
    },
    finish(quotedAspect) {
      if (blocked || toggles !== 2 || aspect !== quotedAspect || inspect(false) ||
          !enabled(submit) || performance.now() - quotedAt >= 2000 || !baselineOkay()) return null;
      armed = !!previous;
      return { chip, epoch };
    },
  };
}

async function run(page, input, previous, validateBaseline) {
  let handle, action, attempted = false;
  try {
    handle = await page.evaluateHandle(bindComposer, { ...input, previous, validateBaseline });
    const { issue, empty } = await handle.evaluate(h => ({ issue: h.issue, empty: h.empty }));
    check(!issue, issue);
    if (!previous && empty) {
      action = (await handle.getProperty('editor')).asElement();
      await action.fill(input.prompt, { timeout: 3000 });
    }
    check(await handle.evaluate(h => h.ready()));
    const quote = await readFlowWebSettings(page, input.targetUrl);
    check(quote.credits === 0, 'CREDIT_LIMIT');
    check(quote.kind === 'image' && quote.model === 'Nano Banana 3' && quote.resolution === '1K' &&
      quote.outputCount === 1 && quote.aspectRatio);
    const proof = await handle.evaluate((h, aspect) => h.finish(aspect), quote.aspectRatio);
    check(proof);
    if (!previous) return proof;

    action = (await handle.getProperty('submit')).asElement();
    attempted = true;
    await action.click({ timeout: 1500 });
    check(await handle.evaluate(h => h.disarm()), 'SUBMIT_UNKNOWN');
    return { clicked: true };
  } catch (e) {
    if (attempted) throw new ComposerError('SUBMIT_UNKNOWN');
    const failure = new ComposerError(['WRONG_PROJECT', 'CREDIT_LIMIT', 'CONFLICT', 'LOGIN_REQUIRED', 'CHALLENGE_REQUIRED']
      .includes(e?.code) ? e.code : 'UI_CHANGED');
    // Only a positive rejection before click initiation can release a reservation.
    // Transport errors, unobserved navigation and click timeouts stay ambiguous.
    if (previous && (e instanceof ComposerError || (e?.code === 'UI_CHANGED' &&
        await handle?.evaluate(h => h.onlySettingsClicks?.()).catch(() => false)))) {
      failure.definitelyNotDispatched = true;
    }
    throw failure;
  } finally {
    await handle?.evaluate(h => h.disarm?.()).catch(() => {});
    await action?.dispose().catch(() => {});
    await handle?.dispose().catch(() => {});
  }
}

export async function prepareFlowWebSubmit(page, targetUrl, spec) {
  check(!busy.has(page), 'BUSY');
  pending.delete(page);
  const input = request(page, targetUrl, spec);
  busy.add(page);
  try {
    const proof = await run(page, input);
    const prepared = Object.freeze({ credits: 0 });
    pending.set(page, { prepared, proof, input });
    return prepared;
  } finally { busy.delete(page); }
}

export async function dispatchFlowWebSubmit(page, targetUrl, spec, prepared, { validateBaseline } = {}) {
  check(!busy.has(page), 'BUSY');
  const saved = pending.get(page);
  check(saved && saved.prepared === prepared, 'CONFLICT');
  pending.delete(page); // Single use, including uncertain clicks or failed re-checks.
  let input;
  try {
    input = request(page, targetUrl, spec);
    check(input.targetUrl === saved.input.targetUrl && input.prompt === saved.input.prompt &&
      input.aspectRatio === saved.input.aspectRatio, 'CONFLICT');
  } catch (e) {
    if (e instanceof ComposerError) e.definitelyNotDispatched = true;
    throw e;
  }
  busy.add(page);
  try { return await run(page, input, saved.proof, validateBaseline); }
  finally { busy.delete(page); }
}
