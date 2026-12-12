
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { readFlowWebSettings } from '../src/flow-web-settings.mjs';

const base='https://flow.google.com/project/11112222-3333-4444-aaaa-555566667777';
const executablePath=process.env.FLOW_TEST_CHROMIUM || chromium.executablePath();
const missing=!existsSync(executablePath);
if(missing && (process.env.FLOW_REQUIRE_BROWSER_TESTS==='1' || process.env.FLOW_TEST_CHROMIUM))throw Error('Chromium not available for required tests.');
const skip=missing?'Chromium is not installed':false;

const fixture=({already=false,quote='0 credits',agent=false,x='x1',model='Nano Banana 3',mismatch=false}={})=>{
  const radio=(label,text)=>'<flow-toggles aria-label="'+label+'"><button role="radio" type="button" aria-checked="true"><span class="toggle-text">'+text+'</span></button></flow-toggles>';
  const overlay='<div class="cdk-overlay-pane"><flow-prompt-box-settings class="settings-content-overlay">'+
    radio('Mode','Image')+radio('Image resolution','1k')+radio('Output count',x)+
    '<button aria-label="Select model family">🍌 '+model+'<br>arrow_drop_down</button>'+
    '<button aria-label="Aspect ratio: 16:9">16:9</button><a href="https://support.google.com/googleone?p=g1_ai_credit_menu">'+quote+'</a></flow-prompt-box-settings></div>';
  return '<!doctype html><meta charset="utf-8"><main><flow-prompt-box><flow-agent-mode-switch><button type="button" aria-label="Flow Agent" aria-pressed="'+agent+'">Agent</button></flow-agent-mode-switch>'+
    '<button class="settings-trigger-button" aria-label="Settings trigger" type="button">🍌 '+(mismatch?'Nano Banana Pro':model)+'<br>crop_16_9<br>'+x+'</button>'+
    '<button id="generate" type="button" aria-label="Start generation">generate</button></flow-prompt-box>'+
    '<div id="menu">'+(already?overlay:'')+'</div></main>'+
    '<script>window.invokes=0;window.toggles=0;const q=document.querySelector("#menu");'+
    'document.querySelector(".settings-trigger-button").onclick=()=>{toggles++;q.innerHTML=q.innerHTML?"":'+JSON.stringify(overlay)+'};'+
    'document.querySelector("#generate").onclick=()=>invokes++;</script>';
};

async function withPages(t,fn) {
  const browser=await chromium.launch({executablePath,headless:true});
  t.after(()=>browser.close());
  await fn(async opts=>{
    const page=await browser.newPage();
    await page.route('**/*',route=>route.request().url()===base
      ?route.fulfill({status:200,contentType:'text/html',body:fixture(opts)})
      :route.abort());
    await page.goto(base);
    return page;
  });
}

test('reads actual Flow overlay labels without submit and restores original open state',{skip},async t=>{
  await withPages(t,async pageFor=>{
    for(const already of [false,true]) {
      const page=await pageFor({already});
      const res=await readFlowWebSettings(page,base);
      assert.deepEqual(res,{kind:'image',model:'Nano Banana 3',resolution:'1K',outputCount:1,credits:0,aspectRatio:'16:9'});
      assert.equal(await page.locator('flow-prompt-box-settings').count(),Number(already));
      assert.deepEqual(await page.evaluate(()=>[invokes,toggles]),[0,already?0:2]);
      await page.close();
    }
  });
});

test('refuses wrong account-page context, Agent mode or stale quote/summary before submitting anything',{skip},async t=>{
  await withPages(t,async pageFor=>{
    for(const opts of [{agent:true},{quote:'credit price not loaded'},{mismatch:true},{x:'x2'}]) {
      const page=await pageFor(opts);
      await assert.rejects(readFlowWebSettings(page,base),{code:'UI_CHANGED'});
      assert.equal(await page.locator('flow-prompt-box-settings').count(),0);
      assert.equal(await page.evaluate(()=>invokes),0);
      await assert.rejects(readFlowWebSettings(page,'https://flow.google.com/project/11112222-3333-4444-aaaa-555566667778'),{code:'WRONG_PROJECT'});
      await page.close();
    }
  });
});
