import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { flowProject } from '../src/config.mjs';

const entry=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
const spec={kind:'image',model:'Nano Banana 3',prompt:'client-only example',maxCredits:0};
const localConfig={
  targetUrl:'https://flow.google.com/project/transport-test-id',
  stateDir:'state',inputDir:'input',outputDir:'output',
  bindings:{},policy:{mode:'operator'},liveUiEnabled:false
};
async function local(t) {
  const dir=await mkdtemp(join(tmpdir(),'gf-transport-'));
  t.after(()=>rm(dir,{force:true,recursive:true,maxRetries:3}));
  const config=join(dir,'flow.json'), job=join(dir,'job.json');
  await writeFile(config,JSON.stringify(localConfig));
  await writeFile(job,JSON.stringify(spec));
  return {config,job};
}

test('stdio client initialize/list/call: no private operator operations or browser needed to plan',{timeout:12000},async t=>{
  const client=new Client({name:'transport-test',version:'1.0.0'});
  // After-hooks run in registration order. Close the SQLite owner before
  // removing its WAL directory, otherwise Windows keeps jobs.sqlite-shm locked.
  t.after(()=>client.close());
  const {config}=await local(t);
  const mcp=new StdioClientTransport({command:process.execPath,args:[entry,'--config',config,'mcp'],stderr:'pipe'});
  let stderr='';
  mcp.stderr?.on('data',b=>{stderr+=b.toString()});
  await client.connect(mcp);
  const list=await client.listTools();
  assert.deepEqual(list.tools.map(t=>t.name),['flow_doctor','flow_plan','flow_submit','flow_status','flow_download','flow_release_browser']);
  const planned=await client.callTool({name:'flow_plan',arguments:{requestId:'wire-test-1',spec}});
  assert.equal(planned.structuredContent?.state,'planned');
  const id=planned.structuredContent.jobId;
  assert.equal(planned.structuredContent.approval,'operator');
  assert.doesNotMatch(JSON.stringify(planned),/client-only example/);
  const duplicate=await client.callTool({name:'flow_plan',arguments:{requestId:'wire-test-1',spec}});
  assert.equal(duplicate.structuredContent?.jobId,id);
  assert.ok(duplicate.structuredContent?.reused);
  const invalid=await client.callTool({name:'flow_plan',arguments:{requestId:'wire-test-2',spec:{...spec,targetUrl:'https://example.com'}}});
  assert.ok(invalid.isError);
  const res=await client.callTool({name:'flow_submit',arguments:{jobId:id}});
  assert.equal(res.structuredContent?.error?.code,'NOT_APPROVED');
  assert.ok(res.isError);
  const status=await client.callTool({name:'flow_status',arguments:{jobId:id}});
  assert.equal(status.structuredContent?.state,'planned');
  assert.doesNotMatch(stderr,/client-only example/);
});

test('CLI accepts project-only URL and refuses unauthorized local actions from noninteractive pipe',async t=>{
  const {config,job}=await local(t);
  const run=(...args)=>spawnSync(process.execPath,[entry,'--config',config,...args],{encoding:'utf8',timeout:7000});
  const out=run('plan','cli-id-exact',job);
  assert.equal(out.status,0,out.stderr);
  const id=JSON.parse(out.stdout).jobId;
  assert.equal(run('status',id).status,0);
  for(const args of [['approve',id,job],['run','cli-id-run',job],['abandon',id,'--checked-flow']]){
    const blocked=run(...args);
    assert.equal(blocked.status,1);
    assert.match(blocked.stderr,/"FORBIDDEN"/);
    assert.equal(blocked.stdout,'');
  }
  const unknown=run('plan','cli-id-exact');
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/"BAD_REQUEST"/);
});

test('URL parser refuses login, arbitrary pages, misleading hosts, URLs with query and project creation',()=>{
  const bad=['http://flow.google.com/project/a','https://flow.google.com.evil.invalid/project/a','https://evil@flow.google.com/project/a','https://flow.google.com/project/a?tab=1','https://flow.google.com/project/a#data','https://flow.google.com/project/new','https://flow.google.com/project/Create','https://accounts.google.com/','https://flow.google.com/about','https://labs.google/fx/tools/flow'];
  for(const url of bad) assert.throws(()=>flowProject(url),{code:'CONFIG'});
  for(const url of ['https://flow.google.com/project/abc-f00-313','https://labs.google/fx/en/tools/flow/project/abc']) assert.equal(flowProject(url),url);
});
