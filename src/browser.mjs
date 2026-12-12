// Host-owned bindings only. No selector, URL, profile or browser command comes from an MCP tool call.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';

const kinds = ['image', 'video', 'edit', 'layer_extract', 'svg', 'depth'];
const options = ['model', 'aspectRatio', 'resolution', 'durationSeconds'];
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');

class BrowserIssue extends Error {
  constructor(reason) {
    const mapped = {
      INVALID_PROJECT: 'CONFIG', INVALID_FIXTURE: 'CONFIG', INVALID_PROFILE: 'CONFIG',
      INVALID_OUTPUT_DIR: 'OUTPUT_INVALID', BROWSER_UNAVAILABLE: 'CONFIG',
      INVALID_SPEC: 'BAD_REQUEST', PROJECT_CHANGED: 'WRONG_PROJECT',
      DOWNLOAD_UNAVAILABLE: 'NOT_SUPPORTED', UNSUPPORTED_DOWNLOAD: 'OUTPUT_INVALID',
      DOWNLOAD_SIZE: 'OUTPUT_INVALID', DOWNLOAD_TIMEOUT: 'DOWNLOAD_FAILED',
    };
    const exact = ['LOGIN_REQUIRED','RATE_LIMITED','CHALLENGE_REQUIRED','CREDIT_LIMIT',
      'SUBMIT_UNKNOWN','DOWNLOAD_FAILED','PROFILE_BUSY','LOW_CONFIDENCE'];
    super(reason);
    this.reason = reason;
    this.code = exact.includes(reason) ? reason : mapped[reason] ?? 'UI_CHANGED';
  }
}
function stop(code) { throw new BrowserIssue(code); }

function validateTarget(address, fixture) {
  let url;
  try { url = new URL(address); } catch { stop('INVALID_PROJECT'); }
  if (url.href !== address || url.username || url.password || url.search || url.hash ||
      address.includes('?') || address.includes('#')) stop('INVALID_PROJECT');
  const path = /^\/project\/(?!new\/?$)[\w-]{1,128}\/?$/;
  if (fixture) {
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !path.test(url.pathname))
      stop('INVALID_FIXTURE');
  } else {
    const labs = /^\/fx\/(?:[A-Za-z]{2,3}(?:-[A-Za-z]{2,8})?\/)?tools\/flow\/project\/(?!new\/?$)[\w-]{1,128}\/?$/;
    if (!(url.origin === 'https://flow.google.com' && path.test(url.pathname)) &&
        !(url.origin === 'https://labs.google' && labs.test(url.pathname))) stop('INVALID_PROJECT');
  }
  return url.origin;
}

// This function runs in the page. Reports facts, never raw text/HTML/URLs to the caller.
// The prompt echo is used only inside the adapter for local exact-match correlation.
function readUI(input) {
  const { target, b, phase, spec, baseline, quote, names, kinds, options } = input;
  const issue = code => ({ issue: code });
  const visible = el => !!el && el.isConnected && !!el.getClientRects().length &&
    !el.closest('[hidden], [inert], [aria-hidden="true"]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  function all(selector, root = document) {
    if (!selector) return [];
    if (typeof selector !== 'string' || selector.length > 512 || selector.includes('>>')) throw Error();
    return [...root.querySelectorAll(selector)];
  }
  const any = selector => all(selector).some(visible);
  function one(selector, root = document) {
    const nodes = all(selector, root);
    return nodes.length === 1 && visible(nodes[0]) ? nodes[0] : null;
  }
  const label = el => el instanceof HTMLSelectElement ?
    el.selectedOptions[0]?.label.trim() : el?.innerText?.trim();
  const text = el => el.isContentEditable ? el.innerText : el.value;
  const disabled = el => !el || el.matches(':disabled') || !!el.closest('[aria-disabled="true"]');
  const nonSubmitting = el => !el.closest('a[href]') &&
    !((el instanceof HTMLButtonElement || el instanceof HTMLInputElement) && el.form && ['submit','image'].includes(el.type));
  const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
  try {
    if (location.hostname === 'accounts.google.com' ||
        (location.hostname === 'flow.google.com' && location.pathname.startsWith('/about')))
      return issue('LOGIN_REQUIRED');
    if (location.href !== target) return issue('PROJECT_CHANGED');
    if (any(b.login) || any('input[type=password]')) return issue('LOGIN_REQUIRED');
    if (any(b.challenge) || any('iframe[src*="/recaptcha/"][src*="/bframe"]')) return issue('CHALLENGE_REQUIRED');
    if (any(b.rateLimit)) return issue('RATE_LIMITED');
    if (any(b.busy)) return issue('UI_BUSY');
    const gallery = one(b.gallery);
    if (!gallery || !b.cards || !b.cardPrompt) return issue('GALLERY_UNAVAILABLE');
    const galleryReady = one(b.galleryReady);
    if (!galleryReady || !gallery.contains(galleryReady)) return issue('GALLERY_NOT_READY');
    const nodes = all(b.cards, gallery);
    const ids = nodes.map(el => el.getAttribute(b.cardIdAttribute ?? 'data-id'));
    if (ids.some(id => !id || !idPattern.test(id)) || new Set(ids).size !== ids.length)
      return issue('CARD_ID_UNSTABLE');
    if (phase === 'observe' || phase === 'download' || phase === 'checkDownload') {
      const candidates = ids.flatMap((id, i) =>
        (input.cardId ? id === input.cardId : !baseline.includes(id)) ? [i] : []);
      if (!candidates.length) return { state: 'pending' };
      if (candidates.length !== 1) return { state: 'ambiguous' };
      const index = candidates[0], card = nodes[index];
      const stateText = card.getAttribute(b.stateAttribute ?? 'data-state');
      const states = ['pending', 'running', 'completed', 'failed']
        .filter(name => (b.states?.[name] ?? name) === stateText);
      if (states.length !== 1) return { state: 'ambiguous' };
      const echo = one(b.cardPrompt, card);
      if (phase === 'download' || phase === 'checkDownload') {
        const action = one(b.download, card);
        if (!echo || states[0] !== 'completed' || disabled(action) ||
            !action.matches('a[download][href]') || new URL(action.href).origin !== location.origin)
          return issue('DOWNLOAD_UNAVAILABLE');
        if (all(b.submit).some(node => node === action || node.contains(action) || action.contains(node)))
          return issue('UNSAFE_BINDING');
        const original = echo.innerText;
        const url = new URL(action.href);
        if (url.hash) return issue('DOWNLOAD_UNAVAILABLE');
        if (phase === 'checkDownload') return { action, echo: original, url: url.href };
        let clicked = false;
        const guard = event => {
          const current = readUI({ ...input, phase: 'checkDownload' });
          if (clicked || !event.composedPath().includes(action) || current.action !== action ||
              current.echo !== original || current.url !== url.href) {
            event.preventDefault();
            event.stopImmediatePropagation();
          } else clicked = true;
        };
        window.addEventListener('click', guard, true);
        return { action, echo: original, url: url.href, clicked: () => clicked,
          disarm() { window.removeEventListener('click', guard, true); } };
      }
      return { state: states[0], cardId: ids[index], echo: echo?.innerText ?? null };
    }

    if (kinds.some(k => all(b.kind?.[k]).length > 1)) return issue('MODE_UNVERIFIED');
    const mode = kinds.filter(k => one(b.kind?.[k]));
    const prompt = one(b.prompt), submit = one(b.submit);
    if (!prompt || !(prompt.isContentEditable || prompt.matches('textarea,input[type=text]')) ||
        !submit?.matches('button,[role=button],input[type=submit]') || prompt === submit)
      return issue('COMPOSER_UNAVAILABLE');
    if (!b.credits || !b.outputCount) return issue('BINDINGS_REQUIRED');
    const cost = label(one(b.credits))?.match(/^(0|[1-9]\d{0,8})(?:\s*(?:AI\s+)?(?:credits?|积分))?$/i);
    const outputs = label(one(b.outputCount));
    const single = /^(?:1|[x×]\s*1|1\s*[x×])$/i.test(outputs ?? '');
    const refs = all(b.references).filter(visible);
    if (phase === 'inspect') {
      const issues = [];
      if (mode.length !== 1) issues.push('MODE_UNVERIFIED');
      if (!one(b.model)) issues.push('OPTION_UNVERIFIED');
      if (!cost) issues.push('QUOTE_UNAVAILABLE');
      if (!single) issues.push('OUTPUT_COUNT_UNVERIFIED');
      if (refs.length || text(prompt)) issues.push('DRAFT_PRESENT');
      return {
        ready: issues.length === 0, kinds: mode, issues,
        capabilities: {
          references: !!b.references && all(b.fileInput).length === 1,
          downloadBound: !!b.download,
          ...Object.fromEntries(options.map(key => [key, !!one(b[key])])),
        },
      };
    }
    if (phase === 'draft' || phase === 'switch') {
      if (refs.length || (text(prompt) && text(prompt) !== spec.prompt)) return issue('DRAFT_PRESENT');
      if (mode.length > 1) return issue('MODE_UNVERIFIED');
      if (mode[0] === spec.kind) return { selected: true };
      const tab = one(b.kindControls?.[spec.kind]);
      if (disabled(tab) || !nonSubmitting(tab) || !tab.matches('[role=tab],[role=radio],input[type=radio]') ||
          tab === submit || tab.contains(submit) || submit.contains(tab)) return issue('MODE_UNVERIFIED');
      return phase === 'switch' ? { action: tab } : { selected: false };
    }
    if (mode.length !== 1 || mode[0] !== spec.kind) return issue('MODE_UNVERIFIED');
    if (phase === 'option') {
      const action = one(b[input.key]);
      if (!action || action === submit || action === prompt) return issue('OPTION_UNVERIFIED');
      return { action };
    }
    for (const key of options) {
      if (spec[key] == null) continue;
      const value = String(spec[key]), el = one(b[key]), current = label(el);
      if (!el || !(current === value || (key === 'durationSeconds' &&
          [value + 's', value + ' s', value + '秒'].includes(current)))) return issue('OPTION_UNVERIFIED');
    }
    if (phase === 'beforeFill' && ((text(prompt) && text(prompt) !== spec.prompt) || refs.length))
      return issue('DRAFT_PRESENT');
    if (phase === 'beforeFill') return { action: prompt };
    if (text(prompt) !== spec.prompt) return issue('PROMPT_CHANGED');
    if (phase === 'beforeUpload') {
      if (!single) return issue('OUTPUT_COUNT_UNVERIFIED');
      if (cost && Number(cost[1]) > spec.maxCredits) return issue('CREDIT_LIMIT');
      const files = all(b.fileInput);
      if (refs.length || !b.references || files.length !== 1 ||
          !files[0].matches('input[type=file]') || disabled(files[0]) ||
          files[0].files.length || (names.length > 1 && !files[0].multiple))
        return issue('REFERENCE_UNVERIFIED');
      return { action: files[0] };
    }
    if (refs.length !== names.length || refs.some(node => node.matches('[aria-busy=true]')))
      return issue('REFERENCE_UNVERIFIED');
    if (names.length) {
      const files = all(b.fileInput);
      if (files.length > 1) return issue('REFERENCE_UNVERIFIED');
      const actual = [...(files[0]?.files ?? [])].map(file => file.name);
      // Some UIs clear the native input once the upload is accepted.
      if (actual.length && (actual.length !== names.length || actual.some((n, i) => names[i] !== n)))
        return issue('REFERENCE_UNVERIFIED');
    }
    if (!cost) return issue('QUOTE_UNAVAILABLE');
    const credits = Number(cost[1]);
    if (credits > spec.maxCredits) return issue('CREDIT_LIMIT');
    if (!single) return issue('OUTPUT_COUNT_UNVERIFIED');
    if (disabled(submit)) return issue('SUBMIT_DISABLED');
    if (baseline) {
      const known = new Set(baseline);
      if (credits !== quote || ids.length !== baseline.length || ids.some(id => !known.has(id)))
        return issue('REVIEW_CHANGED');
    }
    if (phase !== 'arm') return { baseline: ids, credits };

    // Click the *same* node, not an auto-retargeted locator. Re-check at actual
    // dispatch as well as before it; a dynamic quote may change on hover/focus.
    let blocked = false, fired = false;
    const guard = event => {
      if (blocked || fired || !event.composedPath().includes(submit) ||
          one(b.submit) !== submit || readUI({ ...input, phase: 'verify' }).issue) {
        blocked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (event.type === 'click') fired = true;
    };
    const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
    for (const type of events) window.addEventListener(type, guard, true);
    return { action: submit, disarm() {
      for (const type of events) window.removeEventListener(type, guard, true);
      return fired && !blocked;
    } };
  } catch { return issue('INVALID_BINDING'); }
}

async function saveDownload(download, outputDir, timeoutMs, kind) {
  if (!isAbsolute(outputDir)) stop('INVALID_OUTPUT_DIR');
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new BrowserIssue('DOWNLOAD_TIMEOUT')), timeoutMs);
  });
  let src;
  try { src = await Promise.race([download.path(), timeout]); }
  catch { await download.cancel().catch(() => {}); stop('DOWNLOAD_FAILED'); }
  finally { clearTimeout(timer); }
  const meta = await lstat(src);
  if (!meta.isFile() || !meta.size || meta.size > 512 * 1024 * 1024) stop('DOWNLOAD_SIZE');
  const fh = await open(src, 'r');
  const head = Buffer.alloc(1024);
  try { await fh.read(head, 0, 1024, 0); } finally { await fh.close(); }
  // Never trust the suggested filename (or render arbitrary active SVG).
  const header = head.toString('latin1');
  let ext;
  if (head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ext = 'png';
  else if (header.startsWith('\xff\xd8\xff')) ext = 'jpg';
  else if (/^GIF8[79]a/.test(header)) ext = 'gif';
  else if (/^RIFF[\s\S]{4}WEBP/.test(header)) ext = 'webp';
  else if (header.slice(4, 8) === 'ftyp') ext = 'mp4';
  else if (head.readUInt32BE(0) === 0x1a45dfa3) ext = 'webm';
  else if (/^\s*(?:<\?xml[^>]+>\s*)?<svg[\s>]/i.test(head.toString('utf8'))) ext = 'svg.txt';
  else stop('UNSUPPORTED_DOWNLOAD');
  const matching = kind === 'video' ? ['mp4','webm'] :
    ['image','edit','depth'].includes(kind) ? ['png','jpg','gif','webp'] : kind === 'svg' ? ['svg.txt'] : [];
  if (!matching.includes(ext)) stop('UNSUPPORTED_DOWNLOAD');
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const dir = await realpath(outputDir);
  if (dir !== outputDir || (await lstat(outputDir)).isSymbolicLink()) stop('INVALID_OUTPUT_DIR');
  const out = join(dir, 'flow-' + randomUUID() + '.' + ext);
  await copyFile(src, out, constants.COPYFILE_EXCL);
  return { path: out, bytes: meta.size };
}

export function createBrowserAdapter(config) {
  const {
    targetUrl: target, profileDir, chromeChannel, executablePath, timeoutMs = 6000,
    testMode: fixture = false,
  } = config;
  const origin = validateTarget(target, fixture);
  if (typeof profileDir !== 'string' || !isAbsolute(profileDir)) stop('INVALID_PROFILE');
  const b = structuredClone(config.bindings ?? {});
  const common = { target, b, options, kinds };
  let context, page, prepared;
  // The controller serializes operations and releases the dedicated profile when idle.
  async function start() {
    if (context && page && !page.isClosed()) return;
    if (context) await close().catch(() => {});
    const { chromium } = await import('playwright');
    try {
      await mkdir(profileDir, { recursive: true, mode: 0o700 });
      if ((await lstat(profileDir)).isSymbolicLink()) stop('INVALID_PROFILE');
      context = await chromium.launchPersistentContext(profileDir, {
        headless: fixture || config.browserHeadless === true,
        chromiumSandbox: !fixture, acceptDownloads: true, timeout: Math.max(timeoutMs, 15000),
        ...(executablePath ? { executablePath } : { channel: chromeChannel ?? 'chromium' }),
      });
    } catch (err) {
      if (err instanceof BrowserIssue) throw err;
      if (/ProcessSingleton|user data directory is already in use|SingletonLock/.test(err.message)) stop('PROFILE_BUSY');
      stop('BROWSER_UNAVAILABLE');
    }
    try {
      context.setDefaultTimeout(timeoutMs);
      if (fixture) {
        await context.route('**/*', route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      }
      page = context.pages().find(p => p.url() === 'about:blank') ?? await context.newPage();
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.max(timeoutMs, 15000) });
      // The editor often hydrates after DOMContentLoaded; don't guess controls while it does.
      const readinessMarker = config.flowWebInspection
        ? 'flow-project-page flow-prompt-box' : b.gallery;
      if (page.url() === target && readinessMarker) {
        await page.waitForFunction(binding => !!document.querySelector(binding), readinessMarker, {timeout: timeoutMs})
          .catch(() => {});
      }
    } catch {
      // An aborted navigation can leave a live, blank page. Never treat it as
      // a warm session, and never retry the user's operation automatically.
      await close().catch(() => {});
      stop('NAVIGATION_FAILED');
    }
  }
  function args(phase, extra = {}) { return { ...common, ...extra, phase }; }
  async function read(phase, extra) {
    const result = await page.evaluate(readUI, args(phase, extra));
    if (result.issue) stop(result.issue);
    return result;
  }
  async function fixed(phase, extra) {
    const handle = await page.evaluateHandle(readUI, args(phase, extra));
    const error = await handle.evaluate(h => h.issue ?? null);
    if (error) {
      await handle.dispose();
      stop(error);
    }
    const action = (await handle.getProperty('action')).asElement();
    if (!action) {
      await handle.dispose();
      stop(phase === 'download' ? 'DOWNLOAD_UNAVAILABLE' : 'UI_CHANGED');
    }
    return { handle, action };
  }
  async function waitFor(phase, input, retry) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try { return await read(phase, input); }
      catch (err) {
        if (!retry.includes(err.reason) || Date.now() >= deadline) throw err;
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    }
  }
  async function withControl(phase, input, fn) {
    const { handle, action } = await fixed(phase, input);
    try { return await fn(action); }
    finally {
      await action.dispose().catch(() => {});
      await handle.dispose().catch(() => {});
    }
  }
  async function chooseOptions(spec) {
    for (const key of options) {
      if (spec[key] == null) continue;
      if (!b[key]) stop('OPTION_UNVERIFIED');
      await withControl('option', { spec, key }, async check => {
        const result = await check.evaluate((el, { key, value }) => {
          if (!(el instanceof HTMLSelectElement)) return null; // Read-only label, verified before filling.
          if (el.multiple) return -1;
          const matches = Array.from(el.options).filter(o => !o.disabled &&
            (o.label.trim() === value || (key === 'durationSeconds' &&
             [value + 's', value + ' s', value + '秒'].includes(o.label.trim()))));
          if (matches.length !== 1) return -1;
          return el.selectedIndex === matches[0].index ? null : matches[0].index;
        }, { key, value: String(spec[key]) });
        if (result === -1) stop('OPTION_UNVERIFIED');
        if (result !== null) await check.selectOption({ index: result });
      });
    }
  }
  async function prepare(raw) {
    prepared = undefined;
    if (!kinds.includes(raw?.kind) || typeof raw.prompt !== 'string' || !raw.prompt.trim() ||
        !Number.isSafeInteger(raw.maxCredits) || raw.maxCredits < 0) stop('INVALID_SPEC');
    const { references = [], ...rest } = raw;
    const spec = structuredClone(rest);
    if (!Array.isArray(references) || references.some(p => typeof p !== 'string' || !isAbsolute(p)))
      stop('INVALID_SPEC');
    const input = { spec, names: references.map(p => basename(p)) };
    await start();
    const draft = await read('draft', input);
    if (!draft.selected) {
      await withControl('switch', input, el => el.click());
      const after = await waitFor('draft', input, ['COMPOSER_UNAVAILABLE', 'UI_BUSY']);
      if (!after.selected) stop('MODE_UNVERIFIED');
    }
    await chooseOptions(spec);
    await withControl('beforeFill', input, el => el.fill(spec.prompt));
    if (references.length > 0) {
      await withControl('beforeUpload', input, el => el.setInputFiles(references));
    }
    const result = await waitFor('verify', input, [
      'SUBMIT_DISABLED', 'REFERENCE_UNVERIFIED', 'QUOTE_UNAVAILABLE', 'UI_BUSY',
    ]);
    prepared = { ...input, baseline: result.baseline.slice(), quote: result.credits };
    return result;
  }
  async function click() {
    const next = prepared;
    prepared = undefined; // Single use even on disconnect or ambiguous dispatch.
    if (!next || !page || page.isClosed()) stop('NOT_PREPARED');
    const { handle, action } = await fixed('arm', next);
    let dispatched = false;
    try {
      await action.click({ timeout: timeoutMs });
    } finally {
      dispatched = await handle.evaluate(h => h.disarm()).catch(() => false);
      await action.dispose().catch(() => {});
      await handle.dispose().catch(() => {});
    }
    if (!dispatched) stop('SUBMIT_UNKNOWN');
  }
  async function observe(baseline, { promptDigest, cardId } = {}) {
    await start();
    const result = await read('observe', { baseline, cardId });
    if (!result.cardId) return result;
    if ((cardId && result.cardId !== cardId) ||
        !result.echo || !promptDigest || hash(result.echo) !== promptDigest) return { state: 'ambiguous' };
    return { state: result.state, cardId: result.cardId };
  }
  async function download(cardId, { outputDir, promptDigest, kind }) {
    if (!b.download || typeof cardId !== 'string' || !cardId || !isAbsolute(outputDir)) stop('DOWNLOAD_UNAVAILABLE');
    await start();
    const { handle, action } = await fixed('download', { cardId });
    try {
      const { echo, url } = await handle.evaluate(h => ({ echo: h.echo, url: h.url }));
      if (!echo || !promptDigest || hash(echo) !== promptDigest) stop('LOW_CONFIDENCE');
      const [file] = await Promise.all([
        page.waitForEvent('download', { timeout: timeoutMs, predicate: item => item.url() === url }),
        action.click({ timeout: timeoutMs }),
      ]);
      if (!await handle.evaluate(h => h.clicked())) { await file.cancel().catch(() => {}); stop('LOW_CONFIDENCE'); }
      return await saveDownload(file, outputDir, Math.max(timeoutMs, 60000), kind);
    } finally {
      await handle.evaluate(h => h.disarm()).catch(() => {});
      await action.dispose().catch(() => {});
      await handle.dispose().catch(() => {});
    }
  }
  let preparedWeb;
  function checkSameWebBaseline(a,b) {
    if(!Array.isArray(b)||a.length!==b.length) stop('FLOW_GALLERY_CHANGED');
    const expected=a.slice().sort(), actual=b.slice().sort();
    if(expected.some((id,i)=>id!==actual[i])) stop('FLOW_GALLERY_CHANGED');
  }
  async function prepareWeb(spec) {
    preparedWeb=undefined;
    if(!config.flowWebSubmit || !config.liveUiEnabled) throw Object.assign(new Error('Flow web submission is not enabled.'),{code:'FORBIDDEN'});
    return flowWebCall(async()=>{
      const {readFlowWebBaseline}=await import('./flow-web-receipt.mjs');
      const {prepareFlowWebSubmit}=await import('./flow-web-submit.mjs');
      // The gallery can still be rendering after the composer appears. Only
      // wait on this initial read; the re-checks around dispatch stay strict.
      const baseline=await readFlowWebBaseline(page,target,{waitMs:timeoutMs});
      const token=await prepareFlowWebSubmit(page,target,spec);
      checkSameWebBaseline(baseline,await readFlowWebBaseline(page,target));
      preparedWeb={page,baseline,spec,token};
      return {credits:token.credits,baseline};
    });
  }
  async function clickWeb() {
    const prepared=preparedWeb; preparedWeb=undefined;
    if(!config.flowWebSubmit || !config.liveUiEnabled || !prepared || page!==prepared.page || page.isClosed())
      stop('SUBMIT_UNKNOWN');
    return flowWebCall(async()=>{
      if(page!==prepared.page) stop('SUBMIT_UNKNOWN');
      const {readFlowWebBaseline,bindFlowWebBaseline}=await import('./flow-web-receipt.mjs');
      const {dispatchFlowWebSubmit}=await import('./flow-web-submit.mjs');
      let guard;
      try {
        try {
          checkSameWebBaseline(prepared.baseline,await readFlowWebBaseline(page,target));
          guard=await page.evaluateHandle(bindFlowWebBaseline,{targetUrl:target,baseline:prepared.baseline});
          if(!await guard.evaluate(fn=>typeof fn==='function'&&fn()===true)) stop('FLOW_GALLERY_CHANGED');
        } catch(err) {
          err.definitelyNotDispatched=true;
          throw err;
        }
        const result=await dispatchFlowWebSubmit(page,target,prepared.spec,prepared.token,{validateBaseline:guard});
        if(result?.clicked!==true) stop('SUBMIT_UNKNOWN');
      }finally{await guard?.dispose().catch(()=>{});}
    });
  }
  async function flowWebCall(fn) {
    if (!config.flowWebInspection || (config.liveUiEnabled && !config.flowWebSubmit)) {
      throw Object.assign(new Error('The current Flow web inspection profile is not enabled.'),{code:'NOT_SUPPORTED'});
    }
    try {
      await start();
      return await fn();
    } catch (err) {
      if (err instanceof BrowserIssue) throw err;
      const code = ['UI_CHANGED','WRONG_PROJECT','LOW_CONFIDENCE','DOWNLOAD_FAILED','LOGIN_REQUIRED','CHALLENGE_REQUIRED','RATE_LIMITED','OUTPUT_INVALID','BAD_REQUEST','NOT_SUPPORTED','CREDIT_LIMIT','BUDGET_LIMIT','FORBIDDEN','SUBMIT_UNKNOWN','BUSY'].includes(err?.code) ? err.code : 'UI_CHANGED';
      const message = code==='CREDIT_LIMIT' || code==='BUDGET_LIMIT'
        ? 'The Flow page did not show the required zero-credit price.'
        : 'The configured Flow web page could not be verified.';
      throw Object.assign(new Error(message),{code,...(err?.definitelyNotDispatched===true?{definitelyNotDispatched:true}:{})});
    }
  }
  async function close() {
    prepared = undefined;
    preparedWeb = undefined;
    const ctx = context;
    context = page = undefined;
    if (ctx) await ctx.close();
  }
  function protect(fn, fallback) {
    return async (...input) => {
      try { return await fn(...input); }
      catch (error) {
        if (error instanceof BrowserIssue) throw error;
        stop(fallback); // Raw browser exceptions may contain prompts, addresses or HTML.
      }
    };
  }
  return {
    async inspect() {
      try {
        if (config.flowWebInspection) {
          return await flowWebCall(async()=>{
            const { readFlowWebSettings } = await import('./flow-web-settings.mjs');
            const settings = await readFlowWebSettings(page,target);
            const generationEnabled=config.flowWebSubmit===true&&config.liveUiEnabled===true;
            let ready=false, eligibleGallery=false;
            if(generationEnabled) {
              const {readFlowWebBaseline}=await import('./flow-web-receipt.mjs');
              eligibleGallery=await readFlowWebBaseline(page,target,{waitMs:timeoutMs}).then(()=>true,()=>false);
              ready=eligibleGallery&&settings.kind==='image'&&settings.model==='Nano Banana 3'&&
                settings.resolution==='1K'&&settings.aspectRatio==='16:9'&&settings.credits===0&&settings.outputCount===1;
            }
            return {ready,pageReady:true,mode:generationEnabled?'flow-web-zero':'flow-web-inspection',generationEnabled,settings,
              ...(generationEnabled?{eligibleGallery}:{})};
          });
        }
        await start();
        return await read('inspect');
      }
      catch (err) {
        return { ready: false, kinds: [], capabilities: {}, issues: [
          err instanceof BrowserIssue ? err.reason : (err?.code ?? 'UI_CHANGED'),
        ] };
      }
    },
    prepareWeb,
    clickWeb,
    observeWeb: (baseline,options)=>flowWebCall(async()=>{
      const {observeFlowWebJob}=await import('./flow-web-receipt.mjs');
      return observeFlowWebJob(page,target,baseline,options);
    }),
    prepare: protect(prepare, 'UI_CHANGED'),
    click: protect(click, 'SUBMIT_UNKNOWN'),
    observe: protect(observe, 'UI_CHANGED'),
    download: protect(download, 'DOWNLOAD_FAILED'),
    verifyWebResult: (mediaId,promptDigest) =>
      flowWebCall(async()=>{
        const { verifyFlowWebResult } = await import('./flow-web-result.mjs');
        return verifyFlowWebResult(page,target,mediaId,promptDigest);
      }),
    downloadWebOriginal: (mediaId,promptDigest,outputDir) =>
      flowWebCall(async()=>{
        const { downloadFlowWebOriginal } = await import('./flow-web-result.mjs');
        return downloadFlowWebOriginal(page,target,mediaId,promptDigest,outputDir);
      }),
    close: protect(close, 'BROWSER_CLOSE_FAILED'),
  };
}
