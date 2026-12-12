
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flowMediaId, loadConfig } from '../src/config.mjs';
import { createController } from '../src/controller.mjs';
import { openStore } from '../src/store.mjs';
import { sha } from '../src/assets.mjs';

const spec={kind:'image',model:'Nano Banana 3',prompt:'Synthetic test; no network or credential access.'};
const completedCard='11112222-5555-4444-bbbb-555566667777';
const configBase={targetUrl:'https://flow.google.com/project/11112222-3333-4444-aaaa-555566667777',
  stateDir:'state',inputDir:'input',outputDir:'output',bindings:{},flowWebInspection:true,
  liveUiEnabled:true,flowWebSubmit:true,allowedKinds:['image'],policy:{mode:'trusted-client',rolling24hJobs:5}};

function virtualClock(){
  let time=Date.now();
  return {read:()=>time,advance:ms=>{time+=ms;}};
}
async function setup(t,{overrides={},behavior={},clock}={}){
  const root=await mkdtemp(join(tmpdir(),'flow-zero-control-'));
  const file=join(root,'config.json'); await writeFile(file,JSON.stringify(configBase));
  const disk=loadConfig(file); const cfg={...disk,...overrides};
  const events=[];
  const b={
    async prepareWeb(input){events.push(['prepare',input]);return {baseline:[],credits:0};},
    async clickWeb(){events.push(['click']);return behavior.click?.();},
    async observeWeb(baseline,options){events.push(['observe',baseline,options]);return behavior.observe?.()??{state:'waiting'};},
    async downloadWebOriginal(mediaId,promptDigest,dir){events.push(['download',mediaId,promptDigest]);const path=join(dir,'sample.jpg');await writeFile(path,'fixture');return {path,bytes:7};},
    async close(){events.push(['close']);},
  };
  const c=createController(cfg,()=>b,{receiptWaitMs:22,receiptPollMs:4,browserGraceMs:400,...(clock?{clock:clock.read}:{})});
  t.after(async()=>{clock?.advance(2000);await c.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  return {c,cfg,events,root,behavior};
}

test('Zero route gate needs two explicit opt-ins, a UUID project, and a zero cap',async t=>{
 const root=await mkdtemp(join(tmpdir(),'flow-zero-config-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
 const f=join(root,'config.json'); const accepts=async obj=>{await writeFile(f,JSON.stringify(obj));return loadConfig(f);};
 assert.equal((await accepts(configBase)).flowWebSubmit,true);
 for(const settings of [{flowWebInspection:false},{liveUiEnabled:false},{targetUrl:'https://flow.google.com/project/not-a-uuid'},
   {allowedKinds:['image','video']},{policy:{perJobCredits:1}},{policy:{rolling24hCredits:1}},{allowedKinds:['image','image']}]){
   await assert.rejects(accepts({...configBase,...settings}),{code:'CONFIG'});
 }
});

test('A durable attempt precedes the click, UI pending has no card ID, release holds until verified completion',async t=>{
 const behavior={observe:()=>({state:'pending',accepted:true})};
 const {c,cfg,events}=await setup(t,{behavior,clock:virtualClock()});
 await assert.rejects(c.plan({requestId:'bad-video-job',spec:{...spec,kind:'video'}}),{code:'NOT_SUPPORTED'});
 await assert.rejects(c.plan({requestId:'bad-resolution',spec:{...spec,resolution:'2K'}}),{code:'NOT_SUPPORTED'});
 await assert.rejects(c.plan({requestId:'bad-cap-job',spec:{...spec,maxCredits:1}}),{code:'NOT_SUPPORTED'});
 const job=await c.plan({requestId:'durable-fixture-attempt',spec});
 assert.equal(job.route,'flow-web-zero');
 behavior.click=()=>{
   const s=openStore(cfg.stateDir);
   try{
     const at=s.get(job.jobId);
     assert.equal(at.state,'submitting');
     assert.equal(at.quoted,0);
     assert.equal(at.baseline,'[]');
   }finally{s.close();}
 };
 const sent=await c.submit({jobId:job.jobId});
 assert.equal(sent.state,'pending');assert.equal(sent.submission,'observed');
 assert.equal(sent.creditOutcome,'unverified');
 assert.ok(sent.receiptAt>0);assert.equal(sent.cardId,undefined);
 assert.equal(events[0][1].resolution,'1K');
 assert.equal(events.filter(e=>e[0]==='click').length,1);
 assert.equal((await c.submit({jobId:job.jobId})).reused,true);
 await assert.rejects(c.releaseBrowser(),{code:'BUSY'});
 assert.equal(events.filter(e=>e[0]==='close').length,0);
 behavior.observe=()=>({state:'completed',accepted:true,cardId:completedCard});
 const done=await c.status(job.jobId,{refresh:true});
 assert.equal(done.state,'completed');assert.equal(done.cardId,completedCard);
 assert.equal(done.receiptAt,sent.receiptAt);
 const file=await c.download(job.jobId);
 assert.equal(file.bytes,7);assert.equal(file.file,join(job.jobId,'sample.jpg'));
 assert.deepEqual(events.find(e=>e[0]==='download'),['download',completedCard,sha(spec.prompt)]);
 await c.releaseBrowser();assert.equal(events.filter(e=>e[0]==='close').length,1);
});

test('A missing receipt is unknown, blocks a second project click, and leaves grace even if idle',async t=>{
 const clock=virtualClock();
 const {c,events,behavior}=await setup(t,{clock,overrides:{browserIdleSeconds:.01},
   behavior:{observe:()=>{clock.advance(30);return {state:'waiting'};}}});
 const first=await c.plan({requestId:'lost-receipt-fixture',spec});
 const second=await c.plan({requestId:'next-fixture-job',spec:{...spec,prompt:'different, synthetic'}});
 const sent=await c.submit({jobId:first.jobId});
 assert.equal(sent.state,'unknown');assert.equal(sent.note,'RECEIPT_UNCONFIRMED');
 assert.equal(sent.submission,'unconfirmed');assert.equal(sent.nextAction,'poll_same_job');
 assert.equal(sent.receiptAt,null);
 assert.equal((await c.submit({jobId:first.jobId})).reused,true);
 await assert.rejects(c.submit({jobId:second.jobId}),{code:'BUSY'});
 await sleep(20);assert.equal(events.filter(e=>e[0]==='close').length,0);
 await assert.rejects(c.releaseBrowser(),{code:'BUSY'});
 behavior.observe=()=>({state:'pending',accepted:true});
 assert.equal((await c.status(first.jobId,{refresh:true})).state,'pending');
 behavior.observe=()=>({state:'ambiguous'});
 assert.equal((await c.status(first.jobId,{refresh:true})).state,'ambiguous');
 assert.equal(events.filter(e=>e[0]==='click').length,1);
 assert.equal(flowMediaId.safeParse((await c.status(first.jobId)).cardId).success,false);
});

test('Only a positively proven pre-click block undoes the reservation; an uncertain click never replays',async t=>{
 const click=()=>{throw Object.assign(Error('fixture'),{code:'CREDIT_LIMIT',definitelyNotDispatched:true});};
 const {c,cfg,behavior,events}=await setup(t,{behavior:{click}});
 const job=await c.plan({requestId:'blocked-quote-fixture',spec});
 const blocked=await c.submit({jobId:job.jobId});
 assert.equal(blocked.state,'blocked');assert.equal(blocked.note,'CREDIT_LIMIT');
 assert.equal(blocked.uiQuote,null);assert.equal(blocked.submission,'not_attempted');
 const ledger=openStore(cfg.stateDir); try{assert.equal(ledger.get(job.jobId).attempt,null);}finally{ledger.close();}
 await c.releaseBrowser();
 behavior.click=()=>{throw Object.assign(Error('fixture'),{code:'SUBMIT_UNKNOWN'});};
 const uncertain=await c.submit({jobId:job.jobId,spec});
 assert.equal(uncertain.state,'unknown');assert.equal(uncertain.submission,'unconfirmed');
 assert.equal((await c.submit({jobId:job.jobId,spec})).reused,true);
 assert.equal(events.filter(e=>e[0]==='click').length,2); // first was proven pre-dispatch
});

test('Legacy database migration retains an old uncertain job and is repeatable',async t=>{
 const tmp=await mkdtemp(join(tmpdir(),'flow-zero-legacy-'));
 t.after(()=>rm(tmp,{recursive:true,force:true,maxRetries:3}));
 const old=new DatabaseSync(join(tmp,'jobs.sqlite'));
 try {
   old.exec("CREATE TABLE jobs(id TEXT PRIMARY KEY, attempt INTEGER, state TEXT); INSERT INTO jobs VALUES('old-fixture',42,'unknown');");
 }finally{old.close();}
 for(let n=0;n<2;n++){
   const check=openStore(tmp);try{
     assert.deepEqual({...check.get('old-fixture')},{id:'old-fixture',attempt:42,state:'unknown',route:'generic',receipt_at:null});
   }finally{check.close();}
 }
});
