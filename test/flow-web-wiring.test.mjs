
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { createController } from '../src/controller.mjs';
import { sha } from '../src/assets.mjs';

const configBase={targetUrl:'https://flow.google.com/project/fixture-testing',stateDir:'state',
  inputDir:'input',outputDir:'output',bindings:{},flowWebInspection:true,liveUiEnabled:false};

test('current web inspection cannot be configured to submit or inspect a different host',async t=>{
  const root=await mkdtemp(join(tmpdir(),'flow-web-wiring-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  const file=join(root,'test.json');
  for (const variant of [{liveUiEnabled:true},{targetUrl:'https://labs.google/fx/tools/flow/project/test'}]) {
    await writeFile(file,JSON.stringify({...configBase,...variant}));
    assert.throws(()=>loadConfig(file),{code:'CONFIG'});
  }
});

test('existing-image verification sends only a hashed prompt to its browser and contains output paths',async t=>{
  const root=await mkdtemp(join(tmpdir(),'flow-web-wiring-'));
  const file=join(root,'test.json');
  await writeFile(file,JSON.stringify(configBase));
  const cfg=loadConfig(file), id='12345678-1234-1234-1234-123456789abc', expectedPrompt='only working with this one image';
  const observed=[];
  let outside=false;
  const c=createController(cfg,()=>({
    async verifyWebResult(mediaId,digest){observed.push({mediaId,digest});return {state:'completed',cardId:mediaId};},
    async downloadWebOriginal(mediaId,digest,dir){
      observed.push({mediaId,digest});
      if(outside)return {path:join(root,'outside.jpg'),bytes:12};
      const path=join(dir,'verified.jpg');
      await writeFile(path,'synthetic file');
      return {path,bytes:14};
    },
    async close(){},
  }));
  t.after(async()=>{await c.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  await assert.rejects(c.verifyWebResult({mediaId:'not-a-uuid',expectedPrompt}));
  assert.equal(observed.length,0);
  assert.deepEqual(await c.verifyWebResult({mediaId:id,expectedPrompt}),{state:'completed',cardId:id});
  assert.deepEqual(await c.downloadWebOriginal({mediaId:id,expectedPrompt}),{
    mediaId:id,file:join('web-originals',id,'verified.jpg'),bytes:14
  });
  assert.deepEqual(observed,Array(2).fill({mediaId:id,digest:sha(expectedPrompt)}));
  outside=true;
  await assert.rejects(c.downloadWebOriginal({mediaId:id,expectedPrompt}),{code:'OUTPUT_INVALID'});
});
