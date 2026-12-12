import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtemp,rm,mkdir,realpath,lstat } from 'node:fs/promises';
import { join,relative,isAbsolute,sep } from 'node:path';
import { jobSpec,safeKey,jobIdSchema,flowMediaId,webResultPrompt,fault,safeError } from './config.mjs';
import { refsFor,sha } from './assets.mjs';
import { openStore,reserve,pidAlive } from './store.mjs';
import { describeFlowNextAction } from './flow-next-action.mjs';

const flowWebRoute='flow-web-zero';
const protectedStates="'submitting','submitted','unknown','ambiguous','pending','running'";
const observeStates = new Set(['submitting','submitted','unknown','pending','running']);
const busyStatuses = "'preparing','submitting','submitted','unknown','pending','running','ambiguous'";
const canonical = value => value === undefined ? undefined : value && typeof value==='object' ?
  (Array.isArray(value)?value.map(canonical):Object.fromEntries(Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>[k,canonical(value[k])]))) : value;
const digest = obj => sha(JSON.stringify(canonical(obj)));
const cardSafe = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);
function effectivePrompt(spec) {
  if(spec.kind!=='depth') return spec.prompt;
  return 'Create a monochrome relative depth-map preview from the single reference image. Preserve its crop, viewpoint, geometry, silhouettes and relative occlusions. Use dark gray for nearer visible surfaces and increasingly light gray for farther ones; use tones only for depth, not texture, shadow, or material color. Do not add labels or objects. This is a visual estimate, not a measurement. User preference: '+spec.prompt;
}
function publicJob(r) {
  const result={jobId:r.id,state:r.state,kind:r.kind,model:r.model,references:r.ref_count,
    maxCredits:r.max_credits, uiQuote:r.quoted, approvalAt:r.approved, createdAt:r.created,
    ...(r.route===flowWebRoute?{route:r.route,receiptAt:r.receipt_at}:{}),
    ...(r.kind==='depth'?{method:'prompt_estimate'}:{}),...(r.note?{note:r.note}:{}),...(r.card_id?{cardId:r.card_id}:{})};
  return {...result,...describeFlowNextAction(result)};
}

export function createController(config, createAdapter, {receiptWaitMs=25000,receiptPollMs=650,browserGraceMs=60000,clock=Date.now}={}) {
  if (typeof createAdapter!=='function') throw new TypeError('Adapter required');
  if (![receiptWaitMs,receiptPollMs,browserGraceMs].every(v=>Number.isSafeInteger(v)&&v>0) || browserGraceMs<receiptWaitMs)
    throw new TypeError('Invalid monitor timings');
  if(typeof clock!=='function') throw new TypeError('Invalid clock');
  const store=openStore(config.stateDir,{clock}), owner=randomUUID();
  // project is keyed by canonical project ID so an old origin alias cannot reset limits.
  const project=sha(new URL(config.targetUrl).pathname.replace(/\/$/,'').split('/').at(-1));
  const route=config.flowWebSubmit===true?flowWebRoute:'generic';
  const contract=digest({url:config.targetUrl,bindings:config.bindings,...(route===flowWebRoute?{route}:{})});
  let browser, timer, owns=false, tail=Promise.resolve(), closed=false;
  const remembered = new Map();
  function seq(fn) {
    const n=tail.then(fn);
    tail=n.catch(()=>{});
    return n;
  }
  function take() {
    if (closed) throw fault('BUSY','Controller is closed.');
    store.tx(()=>{
      const active=store.one('SELECT owner,pid FROM browser_lock WHERE id=1');
      if (active && active.owner!==owner && pidAlive(active.pid)) throw fault('BUSY','Another local process owns the browser profile. Close it or wait for its idle timeout.');
      store.update('INSERT OR REPLACE INTO browser_lock (id,owner,pid) VALUES (1,?,?)',owner,process.pid);
    });
    owns=true;
    browser ??= createAdapter(config);
    return browser;
  }
  function holdRemaining() {
    if(!owns) return 0;
    const newest=store.one(`SELECT max(attempt) last FROM jobs
      WHERE project_hash=? AND route=? AND state IN (`+protectedStates+`)`,project,flowWebRoute);
    return Math.max(0,(newest?.last??0)+browserGraceMs-store.now());
  }
  function scheduleRelease(delay) {
    clearTimeout(timer);
    timer=setTimeout(()=>{void seq(async()=>{
      const hold=holdRemaining();
      if(hold>0) {scheduleRelease(hold); return;}
      await release();
    }).catch(()=>{});},delay);
    timer.unref();
  }
  async function release() {
    const hold=holdRemaining();
    if(hold>0) {
      scheduleRelease(hold);
      throw fault('BUSY','A Flow image may still be starting. Refresh that same job or let the brief browser hold expire.');
    }
    clearTimeout(timer);
    timer=undefined;
    if (!owns) return;
    try { await browser?.close(); }
    finally {
      browser=undefined;
      store.update('DELETE FROM browser_lock WHERE owner=?',owner);
      owns=false;
    }
  }
  function useBrowser(operation) {
    return seq(async()=>{
      clearTimeout(timer);
      try { return await operation(take()); }
      finally {
        if (owns) scheduleRelease(Math.max(config.browserIdleSeconds*1000,holdRemaining()));
      }
    });
  }
  function row(id) {
    const r=store.get(jobIdSchema.parse(id));
    if (!r || r.project_hash!==project) throw fault('NOT_FOUND','No matching local job in this project.');
    return r;
  }
  const canObserve = r => r.attempt && r.baseline && observeStates.has(r.state);
  function completedRow(id) {
    const r = row(id);
    if(r.state!=='completed'||!cardSafe(r.card_id)) throw fault('LOW_CONFIDENCE','No verified completed result card for this job.');
    return r;
  }
  async function readSpec(input,staging) {
    const spec=jobSpec.parse(input);
    if(route===flowWebRoute){
      spec.resolution ??= '1K';
      if(spec.kind!=='image'||spec.model!=='Nano Banana 3'||spec.resolution!=='1K'||
         (spec.aspectRatio!=null&&spec.aspectRatio!=='16:9')||spec.references.length||spec.maxCredits!==0) {
        throw fault('NOT_SUPPORTED','Current Flow web submission supports one text-only Nano Banana 3 image, 1K, 16:9, at a zero-credit cap.');
      }
    }
    if(!config.allowedKinds.includes(spec.kind)) throw fault('NOT_SUPPORTED','This workflow was not enabled in local configuration.');
    if(spec.maxCredits>config.policy.perJobCredits) throw fault('BUDGET_LIMIT','Job maximum exceeds the configured per-job ceiling.');
    const assets=await refsFor(config.inputDir,spec.references,staging);
    const specHash=digest({contract,...spec,prompt:effectivePrompt(spec),references:assets.map(({name,hash,bytes})=>({name,hash,bytes}))});
    return {spec,assets,specHash};
  }
  // An app pending card is an observable receipt, not billing or proof the task has finished.
  // Keep a bounded grace even after it appears; never infer acceptance from the click alone.
  function applyWebObservation(r,baseline,result) {
    if(!result||result.state==='waiting') return false;
    const id=r.id;
    if(result.state==='pending'&&result.accepted===true&&!result.cardId&&!r.card_id){
      const changed=store.update("UPDATE jobs SET state='pending', receipt_at=coalesce(receipt_at,?), owner_pid=NULL,note=NULL WHERE id=? AND state NOT IN ('abandoned','ambiguous')",store.now(),id);
      return changed.changes>0;
    }
    if(result.state==='completed'&&result.accepted===true&&flowMediaId.safeParse(result.cardId).success&&
        !baseline.includes(result.cardId)&&(!r.card_id||r.card_id===result.cardId)) {
      const changed=store.update("UPDATE jobs SET state='completed',card_id=?,receipt_at=coalesce(receipt_at,?),owner_pid=NULL,note=NULL WHERE id=? AND state NOT IN ('abandoned','ambiguous')",result.cardId,store.now(),id);
      return changed.changes>0;
    }
    store.update("UPDATE jobs SET state='ambiguous',owner_pid=NULL,note='RESULT_AMBIGUOUS' WHERE id=? AND state<>'abandoned'",id);
    return true;
  }
  async function awaitWebReceipt(b,id,baseline) {
    const deadline=store.now()+receiptWaitMs;
    do {
      const r=row(id);
      if(r.state==='abandoned') return publicJob(r);
      const result=await b.observeWeb(baseline,{promptDigest:r.prompt_hash,cardId:r.card_id??undefined});
      if(applyWebObservation(r,baseline,result)) return publicJob(row(id));
      const remaining=deadline-store.now();
      if(remaining<=0) break;
      await sleep(Math.min(receiptPollMs,remaining));
    } while(store.now()<deadline);
    store.update("UPDATE jobs SET state='unknown',owner_pid=NULL,note='RECEIPT_UNCONFIRMED' WHERE id=? AND state='submitted'",id);
    return publicJob(row(id));
  }
  // The config resolves the root natively up front. Verify every descendant
  // before creating the next one, so a junction cannot create files elsewhere.
  async function checkedOutputDirectory(...segments) {
    try {
      const dirRoot=await realpath(config.outputDir);
      const rootStat=await lstat(config.outputDir);
      if(rootStat.isSymbolicLink()||!rootStat.isDirectory()||relative(config.outputDir,dirRoot)!=='')
        throw fault('OUTPUT_INVALID','The configured output root has changed.');
      let dir=dirRoot;
      for(const segment of segments){
        if(!cardSafe(segment)) throw fault('OUTPUT_INVALID','Unexpected output path component.');
        const next=join(dir,segment);
        try{await mkdir(next,{mode:0o700});}catch(e){if(e.code!=='EEXIST') throw e;}
        const st=await lstat(next), canonical=await realpath(next);
        if(st.isSymbolicLink()||!st.isDirectory()||relative(next,canonical)!=='')
          throw fault('OUTPUT_INVALID','Result directory cannot be a link.');
        dir=canonical;
      }
      return {dirRoot,dir};
    } catch(e){if(e?.code==='OUTPUT_INVALID') throw e; throw fault('OUTPUT_INVALID','Cannot safely create the result directory.');}
  }
  function verifyWebRequest(input) {
    if (!config.flowWebInspection) throw fault('NOT_SUPPORTED','The current Flow web inspection profile is not enabled.');
    return {mediaId:flowMediaId.parse(input.mediaId),promptDigest:sha(webResultPrompt.parse(input.expectedPrompt))};
  }
  const controller = {
    webInspectionEnabled: config.flowWebInspection===true,
    async verifyWebResult(input) {
      const {mediaId,promptDigest}=verifyWebRequest(input);
      return useBrowser(b=>b.verifyWebResult(mediaId,promptDigest));
    },
    async downloadWebOriginal(input) {
      const {mediaId,promptDigest}=verifyWebRequest(input);
      return useBrowser(async b=>{
        const {dir,dirRoot}=await checkedOutputDirectory('web-originals',mediaId);
        const result=await b.downloadWebOriginal(mediaId,promptDigest,dir);
        const file=relative(dirRoot,result.path);
        if (!file.startsWith(join('web-originals',mediaId)+sep) || file.split(sep).length!==3 ||
          isAbsolute(file) || !Number.isSafeInteger(result.bytes) || result.bytes<=0) {
          throw fault('OUTPUT_INVALID','Unexpected result file.');
        }
        return {mediaId,file,bytes:result.bytes};
      });
    },
    async doctor() { return useBrowser(b=>b.inspect()); },
    async plan({requestId, spec:input}) {
      const key=sha(safeKey.parse(requestId));
      const {spec,specHash}=await readSpec(input);
      const saved=store.tx(()=>{
        const r=store.one('SELECT * FROM jobs WHERE request_key=?',key);
        if(r) {
          if(r.spec_hash!==specHash || r.project_hash!==project) throw fault('CONFLICT','Request ID already belongs to a different spec or project.');
          return {...publicJob(r),reused:true};
        }
        const id=randomUUID().replaceAll('-','');
        store.update('INSERT INTO jobs (id,request_key,spec_hash,prompt_hash,project_hash,kind,model,ref_count,max_credits,state,created,route) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
          id,key,specHash,sha(effectivePrompt(spec)),project,spec.kind,spec.model,spec.references.length,spec.maxCredits,'planned',store.now(),route);
        return {...publicJob(row(id)),approval:config.policy.mode,uploadsReferences:spec.references.length>0};
      });
      const now=store.now();
      for (const [k,v] of remembered) if(v.expires<now) remembered.delete(k);
      if (!saved.reused || ['planned','approved','blocked'].includes(saved.state)) {
        remembered.delete(saved.jobId);
        remembered.set(saved.jobId,{spec,expires:now+60*60000});
        if(remembered.size>32) remembered.delete(remembered.keys().next().value);
      }
      return saved;
    },
    async approve(id,input) {
      const {specHash}=await readSpec(input);
      return store.tx(()=>{
        const r=row(id);
        if(r.spec_hash!==specHash) throw fault('CONFLICT','This specification or its reference bytes do not match the planned job.');
        if(!['planned','approved','blocked'].includes(r.state)) throw fault('CONFLICT','A job already attempted or currently running cannot be approved again.');
        store.update("UPDATE jobs SET approved=?, state='approved', note=NULL WHERE id=?",store.now(),id);
        return publicJob(row(id));
      });
    },
    async submit({jobId:id, spec:input}) {
      const current=row(id);
      if(current.attempt!==null || current.state==='abandoned') return {...publicJob(current),reused:true};
      if(config.policy.mode==='operator' && (!current.approved || store.now()-current.approved>config.policy.approvalMinutes*60000))
        throw fault('NOT_APPROVED','Run local approve for this job. Approval expires and is not an MCP tool.');
      const memory=remembered.get(id);
      const effective=input??(memory&&memory.expires>=store.now()?memory.spec:undefined);
      if(config.liveUiEnabled!==true) throw fault('FORBIDDEN','Live UI submission is disabled by local configuration.');
      if(current.route!==route) throw fault('CONFLICT','The submission route changed after planning. Reconcile the original job before making a new request.');
      if(!effective) throw fault('BAD_REQUEST','Supply the original spec again; the in-memory copy is not available.');
      return useBrowser(async b=>{
        // Repeating an already attempted ID does not read/stage references again.
        const existing=row(id);
        if(existing.attempt!==null || existing.state==='abandoned') return {...publicJob(existing),reused:true};
        const r=store.tx(()=>{
          const current=row(id);
          if(current.attempt!==null || current.state==='abandoned') return current;
          if(config.policy.mode==='operator' && (!current.approved || store.now()-current.approved>config.policy.approvalMinutes*60000))
            throw fault('NOT_APPROVED','Run local approve for this job. Approval expires and is not an MCP tool.');
          const active=store.one(`SELECT id,state,owner_pid FROM jobs WHERE project_hash=? AND id<>? AND state IN (${busyStatuses}) LIMIT 1`,project,id);
          if(active) throw fault('BUSY','Another job still owns the project. Check its status or reconcile it in Flow.');
          store.update("UPDATE jobs SET state='preparing', owner_pid=?, note=NULL WHERE id=?",process.pid,id);
          return current;
        });
        if(r.attempt!==null || r.state==='abandoned') return {...publicJob(r),reused:true};
        let stage, phase='prepare';
        try {
          const {spec,specHash}=await readSpec(effective);
          if(specHash!==r.spec_hash) throw fault('CONFLICT','The spec, reference bytes, or browser profile bindings changed after planning. Do not reuse this approval.');
          // Check count/budget before any UI work. Quoted use is checked again just before dispatch.
          const daily=store.one('SELECT count(*) attempts, coalesce(sum(quoted),0) used FROM jobs WHERE attempt>? AND project_hash=?',store.now()-86400000,project);
          if(daily.attempts>=config.policy.rolling24hJobs || daily.used>config.policy.rolling24hCredits)
            throw fault('BUDGET_LIMIT','Local rolling limit reached.');
          let assets=[];
          if(spec.references.length) {
            stage=await mkdtemp(join(config.stateDir,'stage-'));
            const staged=await readSpec(effective,stage);
            if(staged.specHash!==r.spec_hash) throw fault('ASSET_INVALID','Reference changed before staging; no files were submitted.');
            assets=staged.assets.map(x=>x.staged);
          }
          const allowedCredits=Math.min(spec.maxCredits,config.policy.perJobCredits,config.policy.rolling24hCredits-daily.used);
          const specForUi={...spec,kind:spec.kind==='depth'?'edit':spec.kind,prompt:effectivePrompt(spec),maxCredits:allowedCredits,references:assets};
          const ui=await (route===flowWebRoute?b.prepareWeb(specForUi):b.prepare(specForUi));
          if (!Number.isSafeInteger(ui?.credits)||ui.credits<0||ui.credits>allowedCredits ||
              !Array.isArray(ui.baseline)||ui.baseline.length>5000||ui.baseline.some(x=>!cardSafe(x))||new Set(ui.baseline).size!==ui.baseline.length) {
            throw fault('CREDIT_LIMIT','Cannot verify both a usable result baseline and an in-budget total UI quote.');
          }
          store.tx(()=>{
            const current=row(id);
            if(config.policy.mode==='operator' && (!current.approved || store.now()-current.approved>config.policy.approvalMinutes*60000))
              throw fault('NOT_APPROVED','The local approval expired while preparing. No submit click was attempted.');
            reserve(store,project,id,ui.credits,config.policy);
            store.update('UPDATE jobs SET baseline=? WHERE id=?',JSON.stringify(ui.baseline),id);
          });
          phase='dispatch';
          remembered.delete(id);
          if(route===flowWebRoute) await b.clickWeb(); else await b.click();
          // A successful DOM click does not prove Google accepted anything.
          store.update("UPDATE jobs SET state='submitted', owner_pid=NULL WHERE id=?",id);
          if(route===flowWebRoute) return await awaitWebReceipt(b,id,ui.baseline);
          return publicJob(row(id));
        } catch(e) {
          const summary=safeError(e);
          if(phase==='dispatch') {
            if(route===flowWebRoute && e?.definitelyNotDispatched===true && row(id).state==='submitting') {
              store.update("UPDATE jobs SET state='blocked', owner_pid=NULL, attempt=NULL, quoted=NULL, baseline=NULL, note=? WHERE id=? AND state='submitting'",summary.code,id);
              return publicJob(row(id));
            }
            store.update("UPDATE jobs SET state='unknown', owner_pid=NULL, note=? WHERE id=? AND state IN ('submitting','submitted')",summary.code,id);
            return publicJob(row(id));
          }
          store.update("UPDATE jobs SET state='blocked', owner_pid=NULL, note=? WHERE id=?",summary.code,id);
          throw fault(summary.code,summary.message);
        } finally {
          if(stage) { try {await rm(stage,{recursive:true,force:true});} catch { /* local owner can remove orphan staging */ } }
        }
      });
    },
    async status(id,{refresh=false}={}) {
      const current=row(id);
      // Even --refresh is a local read when there is no eligible remote job.
      // Do not claim the profile or extend its idle lifetime in that case.
      if(!refresh || !canObserve(current)) return publicJob(current);
      return useBrowser(async b=>{
        const r=row(id);
        if(!canObserve(r)) return publicJob(r);
        if(r.state==='submitting' && pidAlive(r.owner_pid)) throw fault('BUSY','The local submission is still in progress.');
        const baseline=JSON.parse(r.baseline);
        if(r.route===flowWebRoute){
          const result=await b.observeWeb(baseline,{promptDigest:r.prompt_hash,cardId:r.card_id??undefined});
          if(!applyWebObservation(r,baseline,result) && r.state==='submitting')
            store.update("UPDATE jobs SET state='unknown',owner_pid=NULL,note='PROCESS_INTERRUPTED' WHERE id=? AND state='submitting'",id);
          return publicJob(row(id));
        }
        const result=await b.observe(baseline,{promptDigest:r.prompt_hash,cardId:r.card_id??undefined});
        const hasCard=cardSafe(result?.cardId) && !baseline.includes(result.cardId) && (!r.card_id || r.card_id===result.cardId);
        if(result?.state==='ambiguous' || (result?.cardId && !hasCard)) {
          store.update("UPDATE jobs SET state='ambiguous',note='RESULT_AMBIGUOUS' WHERE id=? AND state<>'abandoned'",id);
        } else if (hasCard && ['pending','running','completed','failed'].includes(result?.state)) {
          store.update("UPDATE jobs SET state=?,card_id=?,note=NULL,owner_pid=NULL WHERE id=? AND state<>'abandoned'",result.state,result.cardId,id);
        } else if(r.state==='submitting') {
          store.update("UPDATE jobs SET state='unknown',owner_pid=NULL,note='PROCESS_INTERRUPTED' WHERE id=?",id);
        }
        return publicJob(row(id));
      });
    },
    async download(id) {
      completedRow(id);
      return useBrowser(async b=>{
        const r=completedRow(id);
        if(typeof (r.route===flowWebRoute?b.downloadWebOriginal:b.download)!=='function')
          throw fault('NOT_SUPPORTED','No download control for this profile.');
        const {dir,dirRoot}=await checkedOutputDirectory(r.id);
        const out=r.route===flowWebRoute?await b.downloadWebOriginal(r.card_id,r.prompt_hash,dir)
          :await b.download(r.card_id,{outputDir:dir,promptDigest:r.prompt_hash,kind:r.kind});
        const name=relative(dirRoot,out.path);
        if(!name.startsWith(r.id+sep) || isAbsolute(name) || name.split(sep).length!==2) throw fault('OUTPUT_INVALID','Unexpected output path.');
        return {jobId:id,file:name,bytes:out.bytes};
      });
    },
    abandon(id) {
      return store.tx(()=>{
        const r=row(id);
        if(['completed','failed','abandoned'].includes(r.state)) return publicJob(r);
        if(['preparing','submitting'].includes(r.state) && pidAlive(r.owner_pid))
          throw fault('BUSY','Cannot release a job while its process is still active.');
        store.update("UPDATE jobs SET state='abandoned',owner_pid=NULL,note='LOCAL_ONLY_NOT_CANCELLED_ON_FLOW' WHERE id=?",id);
        return publicJob(row(id));
      });
    },
    releaseBrowser(){ return seq(release); },
    close(){ return seq(async()=>{
      if(closed) return;
      closed=true;
      remembered.clear();
      try {
        clearTimeout(timer);
        // Graceful exits honour the same bounded protection as explicit and idle release.
        for(let hold=holdRemaining();hold>0;hold=holdRemaining()) await sleep(hold);
        await release();
      } finally {store.close();}
    }); }
  };
  return controller;
}
