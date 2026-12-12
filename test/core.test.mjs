import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { createController } from '../src/controller.mjs';
import { loadConfig, flowProject, jobSpec, safeError } from '../src/config.mjs';
import { openStore } from '../src/store.mjs';
import { sha } from '../src/assets.mjs';

// The real SQLite ledger and filesystem are always used. Only the browser boundary is fake.
const image = { kind: 'image', model: 'Nano Banana 3', prompt: '独立测试 / fixture-only-cloud-23047' };
const key = 'private-request-for-offline-tests';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const targetUrl = 'https://flow.google.com/project/local-only';
const refresh = { refresh: true };
const expectCode = code => error => safeError(error).code === code;

async function fixture(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'flow-core-')));
  const controllers = [];
  t.after(async () => {
    try { for (const c of controllers) await c.close(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
  });
  const file = join(root, 'test.json');
  await writeFile(file, JSON.stringify({
    targetUrl, stateDir: 'state', bindings: { prompt: '#draft' },
    liveUiEnabled: true, allowedKinds: ['image', 'edit', 'video', 'depth'], ...options,
  }));
  const config = loadConfig(file);
  const calls = { opens: 0, prepares: 0, clicks: 0, observes: 0, downloads: 0, closes: 0 };
  // Overrides intentionally affect the next call even when the same adapter is kept warm.
  const ui = {
    async inspect() { return { ready: true }; },
    async prepare() { return { credits: 0, baseline: ['before'] }; },
    async click() {},
    async observe() { return { state: 'pending' }; },
    async download(id, { outputDir }) {
      const path = join(outputDir, 'verified.png');
      await writeFile(path, png, { flag: 'wx' });
      return { path, bytes: png.length };
    },
    async close() {},
  };
  const create = (patch = {}) => {
    const c = createController({ ...config, ...patch }, () => {
      calls.opens++;
      return {
        inspect: () => ui.inspect(),
        prepare: (...args) => { calls.prepares++; return ui.prepare(...args); },
        click: (...args) => { calls.clicks++; return ui.click(...args); },
        observe: (...args) => { calls.observes++; return ui.observe(...args); },
        download: (...args) => { calls.downloads++; return ui.download(...args); },
        close: () => { calls.closes++; return ui.close(); },
      };
    });
    controllers.push(c);
    return c;
  };
  const c = create();
  const plan = async (requestId = key, spec = image) => (await c.plan({ requestId, spec })).jobId;
  const db = fn => {
    const store = openStore(config.stateDir);
    try { return fn(store); } finally { store.close(); }
  };
  return { root, config, c, plan, ui, create, calls, db };
}
const trusted = { policy: { mode: 'trusted-client' } };

test('target must name a project, not a lookalike origin, landing page, or URL with parameters', () => {
  for (const good of [targetUrl, 'https://labs.google/fx/en-US/tools/flow/project/dummy-123/'])
    assert.equal(flowProject(good), good);
  for (const bad of ['http://flow.google.com/project/a', 'https://flow.google.com.example.org/project/a',
    'https://name@flow.google.com/project/a', 'https://flow.google.com:8443/project/a',
    'https://flow.google.com/project/new', 'https://flow.google.com/about', targetUrl + '?x=y', targetUrl + '#tab'])
    assert.throws(() => flowProject(bad), expectCode('CONFIG'));
});

test('headless browser mode is opt-in and accepts only booleans', async t => {
  const defaultFixture = await fixture(t);
  const optedIn = await fixture(t, { browserHeadless: true });
  assert.equal(defaultFixture.config.browserHeadless, false);
  assert.equal(optedIn.config.browserHeadless, true);
  await assert.rejects(fixture(t, { browserHeadless: 'true' }), expectCode('CONFIG'));
});

test('input, ledger, and output roots cannot alias or contain one another', async t => {
  const { root } = await fixture(t);
  for (const outputDir of ['inputs', 'state/nested', '.']) {
    const path = join(root, 'overlap.json');
    await writeFile(path, JSON.stringify({ targetUrl, bindings: {}, stateDir: 'state', outputDir }));
    assert.throws(() => loadConfig(path), expectCode('CONFIG'));
  }
});

test('invalid kind-dependent specs never enter the job queue', () => {
  for (const invalid of [
    { prompt: '   ' }, { prompt: 'null\0byte' }, { durationSeconds: 8 }, { kind: 'edit' },
    { kind: 'depth', references: ['a.png', 'b.png'] }, { kind: 'depth', references: ['a.png'], model: 'Other' },
    { maxCredits: -1 }, { maxCredits: 1.5 }, { model: 'line\nbreak' }, { targetUrl },
  ]) assert.equal(jobSpec.safeParse({ ...image, ...invalid }).success, false);
  assert.equal(jobSpec.safeParse({ ...image, kind: 'video', durationSeconds: 8 }).success, true);
});

test('offline idempotency canonicalizes defaults, not prompt differences, and stores no raw prompt or key', async t => {
  const { c, plan, config, calls, db } = await fixture(t);
  const ids = await Promise.all(Array.from({ length: 12 }, () => plan()));
  assert.equal(new Set(ids).size, 1);
  const duplicate = await c.plan({ requestId: key, spec: { references: [], maxCredits: 0, ...image } });
  assert.equal(duplicate.jobId, ids[0]);
  assert.equal(duplicate.reused, true);
  await assert.rejects(plan(key, { ...image, prompt: image.prompt + '!' }), expectCode('CONFLICT'));
  await assert.rejects(c.submit({ jobId: ids[0] }), expectCode('NOT_APPROVED'));
  assert.equal(calls.opens, 0);
  assert.equal(db(s => s.get(ids[0]).prompt_hash), sha(image.prompt));
  for (const file of await readdir(config.stateDir)) {
    if (!file.startsWith('jobs.sqlite')) continue;
    const bytes = await readFile(join(config.stateDir, file));
    for (const privateData of [image.prompt, key]) assert.ok(!bytes.includes(privateData));
  }
});

test('operator approval binds the exact spec and environment, not just the job ID', async t => {
  const { c, plan, calls, create } = await fixture(t);
  const jobId = await plan();
  const modified = { ...image, resolution: '2K' };
  await assert.rejects(c.approve(jobId, modified), expectCode('CONFLICT'));
  await c.approve(jobId, image);
  await assert.rejects(c.submit({ jobId, spec: modified }), expectCode('CONFLICT'));
  await c.releaseBrowser();
  const changed = create({ bindings: { prompt: '#other' } });
  await assert.rejects(changed.submit({ jobId, spec: image }), expectCode('CONFLICT'));
  assert.equal(calls.prepares, 0);
  const other = create({ targetUrl: 'https://flow.google.com/project/unrelated' });
  await assert.rejects(async () => other.status(jobId), expectCode('NOT_FOUND'));
  await assert.rejects(other.plan({ requestId: key, spec: image }), expectCode('CONFLICT'));
});

test('approval expires both before preparation and during a slow preparation', async t => {
  const { c, plan, calls, ui, db } = await fixture(t);
  const jobId = await plan();
  const expire = () => db(s => s.update('UPDATE jobs SET approved=? WHERE id=?', Date.now() - 121 * 60000, jobId));
  await c.approve(jobId, image);
  expire();
  await assert.rejects(c.submit({ jobId }), expectCode('NOT_APPROVED'));
  assert.equal(calls.prepares, 0);
  await c.approve(jobId, image);
  ui.prepare = async () => { expire(); return { credits: 0, baseline: [] }; };
  await assert.rejects(c.submit({ jobId }), expectCode('NOT_APPROVED'));
  assert.equal(calls.clicks, 0);
  assert.equal(db(s => s.get(jobId).attempt), null);
});

test('offline plans remain usable after restart only when the original spec is supplied', async t => {
  const { c, plan, create, calls } = await fixture(t);
  const jobId = await plan();
  await c.approve(jobId, image);
  await c.close();
  const second = create();
  await assert.rejects(second.submit({ jobId }), expectCode('BAD_REQUEST'));
  assert.equal((await second.submit({ jobId, spec: image })).state, 'submitted');
  await second.close();
  assert.equal((await create().submit({ jobId })).reused, true);
  assert.equal(calls.clicks, 1);
});

test('invalid, oversized, and out-of-root references fail locally', async t => {
  const { c, config, root, calls } = await fixture(t);
  await writeFile(join(root, 'outside.png'), png);
  await writeFile(join(config.inputDir, 'invalid.png'), 'not an image');
  await writeFile(join(config.inputDir, 'oversize.png'), Buffer.concat([png, Buffer.alloc(12 * 1024 * 1024)]));
  const escaped = join(config.inputDir, 'link');
  const target = join(root, 'other');
  await mkdir(target);
  await writeFile(join(target, 'outside.png'), png);
  await symlink(target, escaped, process.platform === 'win32' ? 'junction' : 'dir');
  for (const ref of ['../outside.png', '..\\outside.png', 'link/outside.png', 'invalid.png', 'oversize.png', join(root, 'outside.png')]) {
    await assert.rejects(c.plan({ requestId: key, spec: { ...image, references: [ref] } }), expectCode('ASSET_INVALID'));
  }
  assert.equal(calls.opens, 0);
});

test('reference content is bound to both approval and submit, including same-size mutations', async t => {
  const { c, plan, config, calls } = await fixture(t);
  const ref = join(config.inputDir, 'local.png');
  const spec = { ...image, kind: 'edit', references: ['local.png'] };
  await writeFile(ref, png);
  const jobId = await plan(key, spec);
  const changed = Buffer.from(png);
  changed[changed.length - 1] ^= 1;
  await writeFile(ref, changed);
  await assert.rejects(c.approve(jobId, spec), expectCode('CONFLICT'));
  await writeFile(ref, png);
  await c.approve(jobId, spec);
  await writeFile(ref, changed);
  await assert.rejects(c.submit({ jobId }), expectCode('CONFLICT'));
  assert.equal(calls.prepares, 0);
  assert.equal(calls.clicks, 0);
});

test('references use isolated staged bytes, clean up on pre-click failure, and can safely retry', async t => {
  const { c, plan, config, ui, calls } = await fixture(t, trusted);
  const ref = join(config.inputDir, 'client-private-filename.png');
  await writeFile(ref, png);
  const jobId = await plan(key, { ...image, references: [basename(ref)] });
  ui.prepare = async spec => {
    const [copy] = spec.references;
    assert.equal(dirname(dirname(copy)), config.stateDir);
    assert.notEqual(basename(copy), basename(ref));
    assert.deepEqual(await readFile(copy), png);
    if (calls.prepares === 1) throw new Error(image.prompt);
    return { credits: 0, baseline: [] };
  };
  const stages = async () => (await readdir(config.stateDir)).filter(name => name.startsWith('stage-'));
  await assert.rejects(c.submit({ jobId }), e => !e.message.includes(image.prompt) && e.code === 'INTERNAL');
  assert.deepEqual(await stages(), []);
  assert.equal(calls.clicks, 0);
  assert.equal((await c.submit({ jobId })).state, 'submitted');
  assert.deepEqual(await stages(), []);
  await rm(ref);
  assert.equal((await c.submit({ jobId })).reused, true);
  assert.equal(calls.prepares, 2);
  assert.equal(calls.clicks, 1);
});

test('untouched budget and unverified baseline on any invalid quote or gallery snapshot', async t => {
  const { c, plan, calls, ui, db } = await fixture(t, trusted);
  const jobId = await plan();
  for (const incorrect of [
    { credits: 1 }, { credits: -1 }, { credits: null }, { credits: 0.5 }, { credits: '0' },
    { credits: NaN }, { baseline: ['duplicate', 'duplicate'] }, { baseline: ['not an ID'] }, { baseline: null },
  ]) {
    ui.prepare = async () => ({ credits: 0, baseline: [], ...incorrect });
    await assert.rejects(c.submit({ jobId }), expectCode('CREDIT_LIMIT'));
    assert.equal(db(s => s.get(jobId).attempt), null);
  }
  assert.equal(calls.clicks, 0);
});

test('rolling credit and count ceilings include unknown attempts and survive a legacy project URL', async t => {
  const { c, create, plan, ui, calls, db } = await fixture(t, {
    policy: { mode: 'trusted-client', perJobCredits: 4, rolling24hCredits: 5, rolling24hJobs: 2 },
  });
  const paid = { ...image, maxCredits: 4 };
  await assert.rejects(plan('over-budget', { ...paid, maxCredits: 5 }), expectCode('BUDGET_LIMIT'));
  const first = await plan('budget-01', paid);
  const ceilings = [];
  let quote = 4;
  ui.prepare = async spec => { ceilings.push(spec.maxCredits); return { credits: quote, baseline: [] }; };
  ui.click = async () => { throw new Error('lost the connection'); };
  assert.equal((await c.submit({ jobId: first })).state, 'unknown');
  c.abandon(first);
  await c.releaseBrowser();
  const alias = create({ targetUrl: 'https://labs.google/fx/tools/flow/project/local-only/' });
  const { jobId } = await alias.plan({ requestId: 'budget-02', spec: paid });
  quote = 2;
  await assert.rejects(alias.submit({ jobId }), expectCode('CREDIT_LIMIT'));
  quote = 1;
  ui.click = async () => {};
  assert.equal((await alias.submit({ jobId })).uiQuote, 1);
  alias.abandon(jobId);
  const third = (await alias.plan({ requestId: 'budget-03', spec: image })).jobId;
  await assert.rejects(alias.submit({ jobId: third }), expectCode('BUDGET_LIMIT'));
  assert.deepEqual(ceilings, [4, 1, 1]);
  db(s => s.update('UPDATE jobs SET attempt=? WHERE id=?', Date.now() - 25 * 3600000, first));
  quote = 0;
  assert.equal((await alias.submit({ jobId: third })).state, 'submitted');
  assert.equal(calls.clicks, 3);
});

test('many callers share one debit, one click, and one unresolved project lock', async t => {
  const { c, plan, calls, db, ui } = await fixture(t, trusted);
  const jobId = await plan(), other = await plan('another-job');
  let persistedAtClick;
  ui.click = async () => { persistedAtClick = db(s => s.get(jobId)); };
  const replies = await Promise.all(Array.from({ length: 16 }, () => c.submit({ jobId })));
  assert.equal(replies.filter(r => !r.reused).length, 1);
  assert.equal(calls.clicks, 1);
  assert.equal(calls.prepares, 1);
  assert.equal(persistedAtClick.state, 'submitting');
  assert.equal(persistedAtClick.quoted, 0);
  assert.ok(persistedAtClick.attempt > 0);
  assert.deepEqual(JSON.parse(persistedAtClick.baseline), ['before']);
  await assert.rejects(c.submit({ jobId: other }), expectCode('BUSY'));
  await assert.rejects(c.approve(jobId, image), expectCode('CONFLICT'));
  assert.equal(c.abandon(jobId).note, 'LOCAL_ONLY_NOT_CANCELLED_ON_FLOW');
  assert.equal((await c.submit({ jobId })).state, 'abandoned');
  assert.equal((await c.submit({ jobId: other })).state, 'submitted');
  assert.equal(calls.clicks, 2);
});

test('a crash at click leaves a durable uncertain attempt; a new process cannot replay it', async t => {
  const { c, plan, config, calls, db, ui } = await fixture(t, trusted);
  const jobId = await plan();
  const moduleUrl = new URL('../src/controller.mjs', import.meta.url).href;
  // Exit deliberately after the reservation transaction, before cleanup or acknowledgement.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createController } from ${JSON.stringify(moduleUrl)};
    const { config, jobId, spec } = JSON.parse(process.argv[1]);
    const c = createController(config, () => ({
      async prepare() { return { credits: 0, baseline: ['before'] }; },
      async click() { process.exit(71); },
      async close() {},
    }));
    await c.submit({ jobId, spec });
  `, JSON.stringify({ config, jobId, spec: image })], { timeout: 15000, encoding: 'utf8' });
  assert.equal(child.status, 71, child.stderr);
  assert.equal(db(s => s.get(jobId).state), 'submitting');
  assert.equal((await c.submit({ jobId })).reused, true);
  assert.equal((await c.status(jobId, refresh)).state, 'unknown');
  ui.observe = async () => ({ state: 'completed', cardId: 'after-restart' });
  assert.equal((await c.status(jobId, refresh)).state, 'completed');
  assert.equal(calls.clicks, 0);
  assert.equal(calls.prepares, 0);
});

test('only a new, stable, completed result is downloadable; ambiguity cannot clear as the gallery changes', async t => {
  const { c, plan, ui, calls, config } = await fixture(t, trusted);
  const observations = [];
  let next;
  ui.observe = async (baseline, info) => { observations.push({ baseline, info }); return next; };
  for (const [i,cardId] of ['before','not a valid ID'].entries()) {
    const id=await plan('invalid-card-'+i);
    await c.submit({jobId:id});
    next = {state:'completed',cardId};
    assert.equal((await c.status(id,refresh)).state,'ambiguous');
    const checked=observations.length;
    next = {state:'completed',cardId:'would-be-new'};
    assert.equal((await c.status(id,refresh)).state,'ambiguous');
    assert.equal(observations.length,checked);
    await assert.rejects(c.download(id),expectCode('LOW_CONFIDENCE'));
    c.abandon(id);
  }
  assert.deepEqual(observations[0].baseline,['before']);
  assert.equal(observations[0].info.promptDigest,sha(image.prompt));
  const pinned=await plan('subsequent-card-1');
  await c.submit({jobId:pinned});
  next={state:'running',cardId:'result-A'};
  assert.equal((await c.status(pinned,refresh)).state,'running');
  await assert.rejects(c.download(pinned),expectCode('LOW_CONFIDENCE'));
  next={state:'completed',cardId:'result-B'};
  assert.equal((await c.status(pinned,refresh)).state,'ambiguous');
  assert.equal(observations.at(-1).info.cardId,'result-A');
  assert.equal(calls.downloads,0);
  c.abandon(pinned);
  const jobId=await plan('subsequent-card-2');
  await c.submit({jobId});
  next={state:'completed',cardId:'result-C'};
  assert.equal((await c.status(jobId,refresh)).state,'completed');
  const result=await c.download(jobId);
  assert.equal(result.file,join(jobId,'verified.png'));
  assert.equal(result.bytes,png.length);
  assert.deepEqual(await readFile(join(config.outputDir,result.file)),png);
});

test('non-observable status and premature downloads do not claim or wait on a browser profile', async t => {
  const { c, create, plan, calls, ui } = await fixture(t, trusted);
  const active = await plan();
  const unsubmitted = await plan('not-yet-submitted');
  const viewer = create();
  assert.equal((await viewer.status(unsubmitted, refresh)).state, 'planned');
  assert.equal(calls.opens, 0);
  await c.submit({ jobId: active });
  assert.equal((await viewer.status(unsubmitted, refresh)).state, 'planned');
  await assert.rejects(viewer.download(unsubmitted), expectCode('LOW_CONFIDENCE'));
  await assert.rejects(viewer.status(active, refresh), expectCode('BUSY'));
  ui.observe = async () => ({ state: 'completed', cardId: 'only-new-output' });
  await c.status(active, refresh);
  assert.equal((await viewer.status(active, refresh)).cardId, 'only-new-output');
  await assert.rejects(viewer.download(active), expectCode('BUSY'));
  assert.equal(calls.opens, 1);
  assert.equal(calls.observes, 1);
});

test('controllers sharing state lock out competing browser owners until explicit release or idle timeout', async t => {
  const { c, create, ui, calls } = await fixture(t);
  // Shorten the clock only in the injected fixture; production config enforces a 10 s minimum.
  const other = create({ browserIdleSeconds: 0.05 });
  await c.doctor();
  await assert.rejects(other.doctor(), expectCode('BUSY'));
  assert.equal(calls.opens, 1);
  await c.releaseBrowser();
  let release;
  const retired = new Promise(resolve => { release = resolve; });
  ui.close = async () => release();
  await other.doctor();
  let timeout;
  try {
    await Promise.race([retired, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('idle release did not happen')), 3000);
    })]);
  } finally { clearTimeout(timeout); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await c.doctor()).ready, true);
  assert.equal(calls.opens, 3);
});

test('live writes are off by default, including in trusted mode, and disallowed kinds stay offline', async t => {
  const { c, plan, calls, config } = await fixture(t, {
    ...trusted, liveUiEnabled: undefined, allowedKinds: ['image'],
  });
  assert.equal(config.liveUiEnabled, false);
  await assert.rejects(plan('video-disabled', { ...image, kind: 'video' }), expectCode('NOT_SUPPORTED'));
  const jobId = await plan();
  await assert.rejects(c.submit({ jobId }), expectCode('FORBIDDEN'));
  assert.equal((await c.status(jobId)).state, 'planned');
  assert.equal(calls.opens, 0);
});

test('depth uses an explicit estimate via the edit workflow and hashes the actual browser prompt', async t => {
  const { c, config, db, ui } = await fixture(t, trusted);
  await writeFile(join(config.inputDir, 'one.png'), png);
  const spec = { ...image, kind: 'depth', references: ['one.png'] };
  const planned = await c.plan({ requestId: key, spec });
  assert.equal(planned.kind, 'depth');
  assert.equal(planned.method, 'prompt_estimate');
  let sent;
  ui.prepare = async input => { sent = input; return { credits: 0, baseline: [] }; };
  const jobId = planned.jobId;
  await c.submit({ jobId });
  assert.equal(sent.kind, 'edit');
  assert.equal(sent.model, 'Nano Banana 3');
  assert.equal(sent.references.length, 1);
  assert.notEqual(sent.prompt, spec.prompt);
  assert.ok(sent.prompt.includes(spec.prompt));
  assert.equal(db(s => s.get(jobId).prompt_hash), sha(sent.prompt));
  ui.observe = async (_, { promptDigest }) => {
    assert.equal(promptDigest, sha(sent.prompt));
    return { state: 'completed', cardId: 'matched-depth' };
  };
  assert.equal((await c.status(jobId, refresh)).state, 'completed');
});

test('a late observation cannot resurrect a job abandoned by a second operator', async t => {
  const { c, create, plan, ui } = await fixture(t, trusted);
  const other = create();
  const jobId = await plan();
  await c.submit({ jobId });
  ui.observe = async () => {
    assert.equal(other.abandon(jobId).state, 'abandoned');
    return { state: 'completed', cardId: 'too-late' };
  };
  assert.equal((await c.status(jobId, refresh)).state, 'abandoned');
  await assert.rejects(c.download(jobId), expectCode('LOW_CONFIDENCE'));
});

test('a second operator cannot abandon active preparation or dispatch', async t => {
  const { c, plan, ui, create } = await fixture(t, trusted);
  const other = create();
  const jobId = await plan();
  const blocked = [];
  const check = () => {
    try { other.abandon(jobId); } catch (e) { blocked.push(e.code); }
  };
  ui.prepare = async () => { check(); return { credits: 0, baseline: [] }; };
  ui.click = async () => { check(); };
  assert.equal((await c.submit({ jobId })).state, 'submitted');
  assert.deepEqual(blocked, ['BUSY', 'BUSY']);
});

test('confirmed failure releases the project but never turns an attempted ID into a retry', async t => {
  const { c, plan, calls, ui } = await fixture(t, trusted);
  const jobId = await plan();
  await c.submit({ jobId });
  ui.observe = async () => ({ state: 'failed', cardId: 'failed-job' });
  assert.equal((await c.status(jobId, refresh)).state, 'failed');
  await assert.rejects(c.download(jobId), expectCode('LOW_CONFIDENCE'));
  assert.equal((await c.submit({ jobId })).reused, true);
  assert.equal(calls.clicks, 1);
  assert.equal((await c.submit({ jobId: await plan('different-job') })).state, 'submitted');
  assert.equal(calls.clicks, 2);
});

test('a linked output directory is rejected before the adapter receives it', async t => {
  const { c, plan, ui, calls, config, root } = await fixture(t, trusted);
  const jobId = await plan();
  await c.submit({ jobId });
  ui.observe = async () => ({ state: 'completed', cardId: 'verified-card' });
  await c.status(jobId, refresh);
  const unrelated = join(root, 'unrelated');
  await mkdir(unrelated);
  await symlink(unrelated, join(config.outputDir, jobId), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(c.download(jobId), expectCode('OUTPUT_INVALID'));
  assert.equal(calls.downloads, 0);
  assert.deepEqual(await readdir(unrelated), []);
});
