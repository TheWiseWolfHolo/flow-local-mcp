
const triggerSelector='flow-prompt-box button.settings-trigger-button[aria-label="Settings trigger"]';
const overlaySelector='.cdk-overlay-pane flow-prompt-box-settings.settings-content-overlay';
const agentSelector='flow-prompt-box flow-agent-mode-switch button[aria-label="Flow Agent"][aria-pressed="false"]';
const timeout=5000;
const error=(code)=>Object.assign(new Error(code),{code});

function targetOkay(page,target){
  if(typeof target!=='string'||!/^https:\/\/flow\.google\.com\/project\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/?$/i.test(target)||page.url()!==target)
    throw error('WRONG_PROJECT');
}
// Run synchronously in the renderer. Read all labels from the same frame of
// the open panel, not a succession of independently resolved locator calls.
// Never reuse a quote across checks or send page text outside this adapter.
function settingsSnapshot({targetUrl, triggerSelector, agentSelector, overlaySelector, phase, summary}) {
  if (location.href !== targetUrl) return {issue:'WRONG_PROJECT'};
  function one(selector, root = document) {
    const nodes = root.querySelectorAll(selector);
    if (nodes.length !== 1) throw Error();
    const node = nodes[0], box = node.getBoundingClientRect();
    if (!(box.width && box.height && node.checkVisibility({checkVisibilityCSS:true}))) throw Error();
    return node;
  }
  const trigger = one(triggerSelector);
  one(agentSelector);
  if (trigger.disabled || (trigger.form && trigger.type !== 'button') || trigger.closest('a[href]') ||
      (phase !== 'start' && trigger.innerText !== summary)) throw Error();
  const panels = document.querySelectorAll(overlaySelector);
  if (phase === 'start') return {summary:trigger.innerText, open:panels.length !== 0};
  if (panels.length !== 1) throw Error();
  if (phase === 'close') return {};
  const panel = one(overlaySelector);
  function radio(name) {
    const item = one('flow-toggles[aria-label="' + name + '"] button[role=radio][aria-checked=true]', panel);
    return one('.toggle-text', item).innerText.trim();
  }
  const aspect = panel.querySelectorAll('button[aria-label^="Aspect ratio:"]');
  return {
    kind: radio('Mode'), resolution: radio('Image resolution').toUpperCase(), count: radio('Output count'),
    model: one('button[aria-label="Select model family"]', panel).innerText,
    quote: one('a[href*="g1_ai_credit_menu"]', panel).innerText.trim(),
    aspect: aspect.length === 1 ? aspect[0].getAttribute('aria-label') : null,
  };
}
function cleanModel(value) {
  const line=value.trim().split(/\s*\n\s*/)[0].replace(/^🍌\s*/u,'');
  if(!/^Nano Banana (?:3|2\.1|2 Lite|Pro)$/.test(line)) throw error('UI_CHANGED');
  return line;
}
export async function readFlowWebSettings(page,targetUrl) {
  const overlay=page.locator(overlaySelector);
  const trigger=page.locator(triggerSelector);
  let summary, opened=false;
  async function snapshot(phase) {
    const result = await page.evaluate(settingsSnapshot,
      {targetUrl, triggerSelector, agentSelector, overlaySelector, phase, summary});
    targetOkay(page,targetUrl);
    if (result.issue) throw error(result.issue);
    return result;
  }
  try{
    targetOkay(page,targetUrl);
    await trigger.waitFor({state:'visible',timeout});
    const before=await snapshot('start');
    summary=before.summary;
    if(!before.open) {
      await trigger.click({timeout});
      opened=true;
      await overlay.waitFor({state:'visible',timeout});
    }
    const {kind,resolution,count,model:label,quote,aspect}=await snapshot('read');
    const model=cleanModel(label);
    const quoteMatch=quote.match(/^(0|[1-9]\d{0,5}) (?:AI )?credits?$/i);
    const aspectRatio=aspect?.match(/^Aspect ratio:\s*(\d{1,2}:\d{1,2})$/)?.[1];
    if(kind!=='Image'||!['1K','2K'].includes(resolution)||count!=='x1'||!quoteMatch||
       cleanModel(summary)!==model||!/(?:^|\s)x1\s*$/.test(summary))throw error('UI_CHANGED');
    return {kind:'image',model,resolution,outputCount:1,credits:Number(quoteMatch[1]),...(aspectRatio?{aspectRatio}:{})};
  }catch(e){
    throw error(e?.code==='WRONG_PROJECT'?'WRONG_PROJECT':'UI_CHANGED');
  }finally{
    if(opened){
      try {
        await snapshot('close');
        await trigger.click({timeout});
        await overlay.waitFor({state:'hidden',timeout});
      }catch{throw error('UI_CHANGED');}
    }
  }
}
