
const triggerSelector='flow-prompt-box button.settings-trigger-button[aria-label="Settings trigger"]';
const overlaySelector='.cdk-overlay-pane flow-prompt-box-settings.settings-content-overlay';
const agentSelector='flow-prompt-box flow-agent-mode-switch button[aria-label="Flow Agent"][aria-pressed="false"]';
const timeout=5000;
const error=(code)=>Object.assign(new Error(code),{code});

function targetOkay(page,target){
  if(typeof target!=='string'||!/^https:\/\/flow\.google\.com\/project\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/?$/i.test(target)||page.url()!==target)
    throw error('WRONG_PROJECT');
}
async function oneVisible(locator){
  if(await locator.count()!==1||!await locator.isVisible()) throw error('UI_CHANGED');
  return locator;
}
async function readRadio(overlay,name) {
  const item=await oneVisible(overlay.locator('flow-toggles[aria-label="'+name+'"] button[role=radio][aria-checked=true]'));
  return (await (await oneVisible(item.locator('.toggle-text'))).innerText()).trim();
}
function cleanModel(value) {
  const line=value.trim().split(/\s*\n\s*/)[0].replace(/^🍌\s*/u,'');
  if(!/^Nano Banana (?:3|2\.1|2 Lite|Pro)$/.test(line)) throw error('UI_CHANGED');
  return line;
}
async function verifyTrigger(page,target,trigger,summary) {
  targetOkay(page,target);
  await oneVisible(page.locator(agentSelector));
  await oneVisible(trigger);
  if(!await trigger.evaluate(e=>(e.form===null||e.type==='button')&&!e.disabled)||await trigger.innerText()!==summary) throw error('UI_CHANGED');
}
export async function readFlowWebSettings(page,targetUrl) {
  const overlay=page.locator(overlaySelector);
  const trigger=page.locator(triggerSelector);
  let summary, opened=false;
  try{
    targetOkay(page,targetUrl);
    await trigger.waitFor({state:'visible',timeout});
    summary=await (await oneVisible(trigger)).innerText();
    await verifyTrigger(page,targetUrl,trigger,summary);
    if(await overlay.count()===0) {
      await trigger.click({timeout});
      opened=true;
      await overlay.waitFor({state:'visible',timeout});
    }
    await oneVisible(overlay);
    targetOkay(page,targetUrl);
    const kind=await readRadio(overlay,'Mode');
    const resolution=(await readRadio(overlay,'Image resolution')).toUpperCase();
    const count=await readRadio(overlay,'Output count');
    const model=cleanModel(await (await oneVisible(overlay.locator('button[aria-label="Select model family"]'))).innerText());
    const quote=(await (await oneVisible(overlay.locator('a[href*="g1_ai_credit_menu"]'))).innerText()).trim();
    const quoteMatch=quote.match(/^(0|[1-9]\d{0,5}) (?:AI )?credits?$/i);
    const aspect=overlay.locator('button[aria-label^="Aspect ratio:"]');
    const aspectRatio=await aspect.count()===1
      ? (await aspect.getAttribute('aria-label'))?.match(/^Aspect ratio:\s*(\d{1,2}:\d{1,2})$/)?.[1]
      : undefined;
    if(kind!=='Image'||!['1K','2K'].includes(resolution)||count!=='x1'||!quoteMatch||
       cleanModel(summary)!==model||!/(?:^|\s)x1\s*$/.test(summary))throw error('UI_CHANGED');
    await verifyTrigger(page,targetUrl,trigger,summary);
    return {kind:'image',model,resolution,outputCount:1,credits:Number(quoteMatch[1]),...(aspectRatio?{aspectRatio}:{})};
  }catch(e){
    throw error(e?.code==='WRONG_PROJECT'?'WRONG_PROJECT':'UI_CHANGED');
  }finally{
    if(opened&&page.url()===targetUrl&&await overlay.count()===1&&await trigger.count()===1){
      try {
        await verifyTrigger(page,targetUrl,trigger,summary);
        await trigger.click({timeout});
        await overlay.waitFor({state:'hidden',timeout});
      }catch{throw error('UI_CHANGED');}
    } else if(opened) { throw error('UI_CHANGED'); }
  }
}
