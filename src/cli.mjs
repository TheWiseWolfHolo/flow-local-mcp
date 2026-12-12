#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { loadConfig,safeError,fault } from './config.mjs';
import { createController } from './controller.mjs';
import { createBrowserAdapter } from './browser.mjs';
import { serve } from './mcp.mjs';
const usage=`flow-local [--config FILE] COMMAND
  mcp                               Start local MCP over stdio
  profile                           Print dedicated browser profile path
  doctor                            Check configured project and settings, no submit
  verify-web-result MEDIA_ID SPEC   Verify an existing Flow image against SPEC.prompt
  download-web-original MEDIA_ID SPEC  Verify and download the original 1K image only
  plan REQUEST_ID SPEC.json         Make an offline, idempotent job
  approve JOB_ID SPEC.json          Local owner approval, including listed uploads
  submit JOB_ID SPEC.json           Click at most once with the approved configuration
  run REQUEST_ID SPEC.json          Local interactive operator shortcut: plan + approve + submit
  status JOB_ID [--refresh]         Read local state or reconcile in Flow
  download JOB_ID                   Download a confirmed result into the output root
  abandon JOB_ID --checked-flow     Release local interlock only; does not cancel on Google
  help                              Print this message
`;
let c, isServer=false;
function specFile(file) {
  if(!file) throw fault('BAD_REQUEST','Specify an original job spec JSON file.');
  try {return JSON.parse(readFileSync(file,'utf-8').replace(/^\uFEFF/,''));}
  catch {throw fault('BAD_REQUEST','Cannot read the job spec JSON file.');}
}
try {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{config:{type:'string'},refresh:{type:'boolean'},'checked-flow':{type:'boolean'},help:{type:'boolean',short:'h'}}});
  const [cmd,a,b]=positionals;
  const count={mcp:0,profile:0,doctor:0,'verify-web-result':2,'download-web-original':2,plan:2,approve:2,submit:2,run:2,status:1,download:1,abandon:1};
  const print=out=>process.stdout.write(JSON.stringify(out,null,2)+'\n');
  if(values.help||!cmd||cmd==='help') process.stdout.write(usage);
  else {
    if(!Object.hasOwn(count,cmd)||count[cmd]!==positionals.length-1 ||
      (values.refresh && cmd!=='status') || (values['checked-flow'] && cmd!=='abandon'))
      throw fault('BAD_REQUEST','Invalid command or flags. See flow-local help.');
    isServer=cmd==='mcp';
    const conf=loadConfig(values.config);
    if(cmd==='profile') print({profileDir:conf.profileDir});
    else c=createController(conf,createBrowserAdapter);
    switch(cmd) {
      case 'mcp': await serve(c); break;
      case 'doctor': print(await c.doctor()); break;
      case 'verify-web-result': print(await c.verifyWebResult({mediaId:a,expectedPrompt:specFile(b).prompt})); break;
      case 'download-web-original': print(await c.downloadWebOriginal({mediaId:a,expectedPrompt:specFile(b).prompt})); break;
      case 'plan': print(await c.plan({requestId:a,spec:specFile(b)})); break;
      case 'approve':
        if(!process.stdin.isTTY) throw fault('FORBIDDEN','Approval must be run in a local interactive terminal.');
        print(await c.approve(a,specFile(b)));break;
      case 'submit': print(await c.submit({jobId:a,spec:specFile(b)}));break;
      case 'run': {
        if(!process.stdin.isTTY) throw fault('FORBIDDEN','Run must be invoked in the local owner’s interactive terminal.');
        const spec=specFile(b), p=await c.plan({requestId:a,spec});
        if(['planned','approved','blocked'].includes(p.state)) await c.approve(p.jobId,spec);
        print(await c.submit({jobId:p.jobId,spec}));break;
      }
      case 'status': print(await c.status(a,{refresh:values.refresh}));break;
      case 'download': print(await c.download(a));break;
      case 'abandon':
        if(!values['checked-flow']||!process.stdin.isTTY)
          throw fault('FORBIDDEN','After checking Flow manually, use --checked-flow in a local interactive terminal.');
        print(c.abandon(a));break;
    }
  }
} catch(e) {
  await c?.close().catch(()=>{});
  const error=safeError(e);
  process.stderr.write(JSON.stringify(error)+'\n');process.exitCode=1;
} finally {
  if(!isServer) await c?.close().catch(()=>{});
}
