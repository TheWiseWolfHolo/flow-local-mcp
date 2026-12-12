import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { jobSpec,safeKey,jobIdSchema,safeError } from './config.mjs';

const read={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const localWrite={readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const externalWrite={readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:true};
export function makeServer(controller) {
  const server=new McpServer({name:'flow-local',version:'0.1.0'},{instructions:
    'Use flow_plan first. It is offline and does not upload. Unless operator already configured trusted-client mode, the operator must approve the identical spec from their local CLI. Do not approve on their behalf. Use flow_submit once with the returned jobId. An ambiguous or unknown outcome may still use credits: refresh or ask the operator to inspect Flow, never generate again to resolve it. Do not pass secrets in prompts; only approved reference images are sent to Google. Model and capability availability are account dependent.'});
  const register=(name,description,inputSchema,annotations,fn)=>server.registerTool(name,{description,inputSchema,annotations},async(args)=>{
    try {const value=await fn(args);return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};}
    catch(e) {const error=safeError(e);return {isError:true,content:[{type:'text',text:JSON.stringify(error)}],structuredContent:{error}};}
  });
  register('flow_doctor','Read-only check of the configured project/browser profile. Does not fill a prompt, upload or generate.',{}, {...read,openWorldHint:true},()=>controller.doctor());
  register('flow_plan','Validate a generation and create/reuse a stable local job. Does not open Flow or upload. requestId must remain the same when retrying the same operation. Exact UI model label is required.',{requestId:safeKey,spec:jobSpec},localWrite,args=>controller.plan(args));
  register('flow_submit','Submit a previously planned job at most once. May upload only its declared references and spend up to the approved credits. If supplied, spec must exactly match plan; otherwise same-process memory is used. No retry after a possibly dispatched click.',{jobId:jobIdSchema,spec:jobSpec.optional()},externalWrite,args=>controller.submit(args));
  register('flow_status','Read local state or, with refresh=true, look for the correlated job card in Flow. Does not submit. A successful click alone is not completion.',{jobId:jobIdSchema,refresh:z.boolean().optional()}, {...read,openWorldHint:true},({jobId,refresh})=>controller.status(jobId,{refresh}));
  register('flow_download','Download from the confirmed completed result card into the local project output folder. Never shares on Flow. Requires a UI profile with the final download button configured.',{jobId:jobIdSchema}, {readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},({jobId})=>controller.download(jobId));
  register('flow_release_browser','Close this MCP server’s dedicated browser session, preserving local profiles and jobs. Does not close the user’s normal Chrome profile.',{},localWrite,async()=>{await controller.releaseBrowser();return {released:true};});
  return server;
}
export async function serve(controller) {
  const server=makeServer(controller), transport=new StdioServerTransport();
  let stopping=false;
  const stop=async()=>{ if(!stopping){stopping=true;await server.close();await controller.close();} };
  await server.connect(transport);
  const prior=transport.onclose;
  transport.onclose=()=>{prior?.();void stop().catch(()=>{});};
  process.once('SIGINT',()=>void stop().finally(()=>process.exit(0)));
  process.once('SIGTERM',()=>void stop().finally(()=>process.exit(0)));
  process.stdin.once('end',()=>void stop().catch(()=>{}));
  return server;
}
