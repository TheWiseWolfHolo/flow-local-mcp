import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createBrowserAdapter } from '../src/browser.mjs';

// Minimal, deliberately synthetic UI contract. No Flow page, account or third-party requests.
const bindings = {
  kind: { image: '#image[aria-selected=true]', video: '#video[aria-selected=true]' },
  kindControls: { image: '#image', video: '#video' },
  prompt: '#prompt', model: '#model', credits: '#quote', outputCount: '#count',
  fileInput: '#upload', references: '[data-ready]', durationSeconds: '#seconds',
  submit: '#go', gallery: '#gallery', galleryReady: '#gallery[data-results-ready=true]', cards: 'article', cardPrompt: '.echo', download: 'a[download]',
  login: '#login', rateLimit: '#rate', challenge: '#challenge',
};
const spec = { kind: 'image', prompt: 'sunset & clouds 🌅', model: 'Nano Banana 3', maxCredits: 0 };
const promptDigest = createHash('sha256').update(spec.prompt).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwL1WwAAAABJRU5ErkJggg==', 'base64');
const executablePath = process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const skip = existsSync(executablePath) ? false : 'Install Playwright Chromium or set FLOW_TEST_CHROMIUM.';
if (skip && (process.env.FLOW_REQUIRE_BROWSER_TESTS === '1' || process.env.FLOW_TEST_CHROMIUM)) {
  throw new Error('Chromium browser tests are required. ' + skip);
}

function fixture(id) {
  return `<!doctype html><html><meta charset="UTF-8">
  <body>
   <h1 id="${id}">Fixture</h1>
   <button role="tab" aria-selected="true" id="image">Image</button>
   ${id === 'form-tab' ? '<form action="/clicked" method="POST"><button role="tab" aria-selected="false" id="video">Video</button></form>' : '<button role="tab" aria-selected="false" id="video">Video</button>'}
   <select id="model"><option>Other model</option><option>Nano Banana 3</option><option>Veo 3.1 Lite</option></select>
   <label id="seconds">8 s</label>
   <textarea id="prompt">${id === 'draft' ? 'Existing local draft' : ''}</textarea>
   <input hidden type="file" multiple id="upload">
   <div id="refs"></div>
   <button id="go">Create</button>
   ${id === 'duplicate' ? '<button id="go">Create again</button>' : ''}
   <span id="quote">${id === 'price' ? '7 credits' : id === 'invalidprice' ? '5–10 credits' : '0 AI credits'}</span>
   <span id="count">${id === 'many' ? 'x4' : '×1'}</span>
   <section id="gallery" ${id === 'hydrating' ? '' : 'data-results-ready="true"'}><article data-id="old" data-state="completed"><span class="echo">Older result</span></article></section>
   <script>
   const $ = id => document.getElementById(id);
   $('video').onclick = () => {
     $('image').setAttribute('aria-selected','false'); $('video').setAttribute('aria-selected','true');
     $('quote').innerText = '5 credits';
   };
   $('upload').onchange = () => {
     for (const file of $('upload').files) {
       const item = document.createElement('span');item.innerText=file.name;
       if ('${id}' !== 'stale') item.setAttribute('data-ready','1');
       $('refs').append(item);
     }
   };
   if ('${id}' === 'changed') $('go').onmousedown = () => $('quote').innerText='1 credit';
   if ('${id}' === 'mutated') $('go').onmousedown = () => $('prompt').value = 'not what was approved';
   if ('${id}' === 'redirect') history.replaceState(null, '', '/project/elsewhere');
   $('go').onclick = () => {
     fetch('/clicked', {method:'POST'});
     const card = document.createElement('article');
     card.dataset.id='job-2'; card.dataset.state='completed';
     const echo = document.createElement('span'); echo.className='echo';
     echo.innerText='${id}' === 'wrong' ? 'An unrelated generation' : $('prompt').value;
     card.append(echo);
     const link = document.createElement('a');link.href='/download';link.download='../../receipt.exe';link.textContent='Download';
     card.append(link);
     $('gallery').append(card);
     if ('${id}' === 'multiple') {
       const second = card.cloneNode(true);second.dataset.id='job-3';$('gallery').append(second);
     }
   };
   </script></body></html>`;
}

async function setup(t, id) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'flow-test-')));
  const events = [];
  const server = createServer((req, res) => {
    events.push(req.url);
    if (req.url === '/project/navigation' && events.filter(path => path === req.url).length === 1) {
      // A no-content document fails initial navigation without redirecting or loading a UI.
      res.writeHead(204); res.end();
    } else if (req.url === '/download') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition':'attachment; filename=untrusted.exe' });
      res.end(png);
    } else if (req.url === '/clicked') {
      res.writeHead(204);res.end();
    } else {
      res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' }); res.end(fixture(id));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = {
    bindings, profileDir: join(dir, 'profile'), testMode: true, executablePath,
    timeoutMs: 1200, targetUrl: 'http://127.0.0.1:' + server.address().port + '/project/' + id,
  };
  const adapter = createBrowserAdapter(config);
  t.after(async () => {
    await adapter.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  });
  return { adapter, events, dir, config };
}

test('adapter restricts destinations and separates the fixture transport', () => {
  const profileDir = join(tmpdir(), 'flow-profile');
  for (const targetUrl of [
    'http://127.0.0.1:5986/project/ok', 'https://flow.google.com/project/new',
    'https://flow.google.com/project/id?next=abc', 'https://flow.google.com/notproject/1',
    'https://other.example/project/1', 'https://labs.google/fx/tools/flow/',
    'https://flow.google.com/project/a/../b', 'https://name@flow.google.com/project/ok',
  ]) assert.throws(() => createBrowserAdapter({targetUrl, profileDir}), { code: 'CONFIG' });
  for (const targetUrl of ['https://flow.google.com/project/id', 'https://labs.google/fx/zh-CN/tools/flow/project/id']) {
    assert.doesNotThrow(() => createBrowserAdapter({targetUrl, profileDir}));
    assert.throws(() => createBrowserAdapter({targetUrl, profileDir, testMode:true}));
  }
});

test('launch is lazy, headless is opt-in and a launch failure never changes modes', async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'flow-launch-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const launches = [];
  t.mock.method(chromium, 'launchPersistentContext', async (dir, {headless, chromiumSandbox}) => {
    launches.push({dir, headless, chromiumSandbox});
    throw new Error('synthetic launch failure');
  });
  const targetUrl = 'https://flow.google.com/project/fixture';
  for (const browserHeadless of [undefined, false, true]) {
    const before = launches.length;
    const adapter = createBrowserAdapter({profileDir, targetUrl, browserHeadless});
    assert.equal(launches.length, before);
    assert.deepEqual((await adapter.inspect()).issues, ['BROWSER_UNAVAILABLE']);
    assert.deepEqual(launches.slice(before), [{dir:profileDir, headless:browserHeadless === true, chromiumSandbox:true}]);
    await adapter.close();
  }
});

test('real browser: failed navigation is not reused; only the next explicit call restarts', {skip}, async t => {
  const { adapter, events } = await setup(t, 'navigation');
  const visits = () => events.filter(p => p === '/project/navigation').length;
  assert.deepEqual((await adapter.inspect()).issues, ['NAVIGATION_FAILED']);
  assert.equal(visits(), 1);
  assert.equal((await adapter.inspect()).ready, true);
  assert.equal((await adapter.inspect()).ready, true);
  assert.equal(visits(), 2);
  assert.equal(events.includes('/clicked'), false);
});

test('real browser: read-only inspection, single click, prompt correlation, download and warm reuse', {skip}, async t => {
  const { adapter, events, dir } = await setup(t, 'good');
  const info = await adapter.inspect();
  assert.equal(info.ready, true, JSON.stringify(info));
  assert.deepEqual(info.kinds, ['image']);
  const { baseline, credits } = await adapter.prepare(spec);
  assert.deepEqual(baseline, ['old']);
  assert.equal(credits, 0);
  assert.deepEqual(await adapter.observe(baseline, {promptDigest}), {state:'pending'});
  assert.equal(events.includes('/clicked'), false);
  await adapter.click();
  await assert.rejects(adapter.click(), {reason:'NOT_PREPARED'});
  assert.deepEqual(await adapter.observe(baseline, {promptDigest}), {state:'completed',cardId:'job-2'});
  assert.deepEqual(await adapter.observe(baseline), {state:'ambiguous'});
  const outputDir = join(dir,'outputs');
  await assert.rejects(adapter.download('job-2',{outputDir,promptDigest:'incorrect',kind:'image'}),{code:'LOW_CONFIDENCE'});
  assert.equal(events.includes('/download'),false);
  await assert.rejects(adapter.download('job-2',{outputDir,promptDigest,kind:'video'}),{reason:'UNSUPPORTED_DOWNLOAD'});
  const file = await adapter.download('job-2', {outputDir,promptDigest,kind:'image'});
  assert.match(file.path, /flow-[\da-f-]+\.png$/);
  assert.equal(file.bytes, png.length);
  assert.deepEqual(await readFile(file.path), png);
  assert.equal(events.filter(p=>p==='/clicked').length, 1);
  assert.equal(events.filter(p=>p==='/project/good').length, 1);
});

test('real browser: tab, strict native model selection and staged reference', {skip}, async t => {
  const { adapter, events, dir } = await setup(t, 'reference');
  const filename = join(dir,'ref.png'); await writeFile(filename,png);
  const input = {...spec,model:'Veo 3.1 Lite', kind:'video',durationSeconds:8,references:[filename],maxCredits:5};
  const {baseline,credits} = await adapter.prepare(input);
  assert.equal(credits,5); assert.equal(events.includes('/clicked'),false);
  await adapter.click();
  assert.deepEqual(await adapter.observe(baseline,{promptDigest}),{state:'completed',cardId:'job-2'});
});

for (const [id, reason] of Object.entries({
  hydrating:'GALLERY_NOT_READY', many:'OUTPUT_COUNT_UNVERIFIED', price:'CREDIT_LIMIT', invalidprice:'QUOTE_UNAVAILABLE',
  duplicate:'COMPOSER_UNAVAILABLE', draft:'DRAFT_PRESENT', challenge:'CHALLENGE_REQUIRED',
  rate:'RATE_LIMITED', login:'LOGIN_REQUIRED', redirect:'PROJECT_CHANGED', stale:'REFERENCE_UNVERIFIED',
})) test('real browser: blocks '+id+' before dispatch', {skip}, async t => {
  const {adapter, events, dir} = await setup(t,id);
  const input = {...spec};
  if (id === 'stale') {
    const ref = join(dir,'ref.png'); await writeFile(ref, png); input.references = [ref];
  }
  await assert.rejects(adapter.prepare(input), {reason});
  await assert.rejects(adapter.click(), {reason:'NOT_PREPARED'});
  assert.equal(events.includes('/clicked'),false);
});

for (const id of ['changed','mutated']) test('real browser: blocks '+id+' at dispatch', {skip}, async t => {
  const {adapter,events} = await setup(t,id);
  const { baseline } = await adapter.prepare(spec);
  await assert.rejects(adapter.click(), {code:'SUBMIT_UNKNOWN'});
  assert.deepEqual(await adapter.observe(baseline,{promptDigest}),{state:'pending'});
  assert.equal(events.includes('/clicked'),false);
});

for (const id of ['wrong','multiple']) test('real browser: refuses '+id+' new result(s)', {skip}, async t => {
  const {adapter} = await setup(t,id);
  const { baseline } = await adapter.prepare(spec);
  await adapter.click();
  assert.deepEqual(await adapter.observe(baseline, { promptDigest }), { state:'ambiguous' });
  const result = await adapter.observe(baseline,{cardId:'job-2',promptDigest});
  assert.deepEqual(result,id === 'multiple' ? {state:'completed',cardId:'job-2'} : {state:'ambiguous'});
});

// Opt in: FLOW_BROWSER_BENCH=1 node --test --test-name-pattern="fixture benchmark" test/browser.test.mjs
// Times direct inspect(), not browser shutdown, Node startup, LLM time or Google service latency.
if (process.env.FLOW_BROWSER_BENCH === '1') test('fixture benchmark: cold vs reused local browser', async t => {
  assert.ok(!skip, String(skip));
  const { adapter, events } = await setup(t, 'bench');
  const cold = [], warm = [];
  async function measure(list) {
    const start = performance.now();
    const result = await adapter.inspect();
    list.push(performance.now() - start);
    assert.ok(result.ready, JSON.stringify(result));
    return Buffer.byteLength(JSON.stringify(result));
  }
  let responseBytes;
  for (let round = 0; round < 7; round++) {
    await measure(cold);
    for (let k = 0; k < 5; k++) responseBytes = await measure(warm);
    await adapter.close();
  }
  const navigations = events.filter(path => path === '/project/bench').length;
  const submits = events.filter(path => path === '/clicked').length;
  assert.equal(navigations, cold.length);
  assert.equal(submits, 0);
  const report = list => {
    const ordered = [...list].sort((a,b) => a - b);
    const at = q => Number(ordered[Math.ceil(q * ordered.length) - 1].toFixed(3));
    return {n:list.length, medianMs:at(.5), p95Ms:at(.95), minMs:at(.01), maxMs:at(1)};
  };
  t.diagnostic(JSON.stringify({cold:report(cold), warm:report(warm), navigations, submits, responseBytes}));
});

test('real browser: method cannot trigger a form submit via a misbound mode tab', {skip}, async t => {
  const {adapter, events} = await setup(t,'form-tab');
  await assert.rejects(adapter.prepare({...spec,kind:'video',model:'Veo 3.1 Lite',maxCredits:5}),{reason:'MODE_UNVERIFIED'});
  assert.equal(events.includes('/clicked'),false);
});
