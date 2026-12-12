import { readFileSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, dirname, join, relative, isAbsolute, sep } from 'node:path';
import { z } from 'zod';

export const kinds = ['image','edit','video','depth'];
const uint = z.number().int().min(0).max(100000);
const choice = z.string().min(1).max(100).refine(s => !/[\x00-\x1f\x7f]/.test(s));
const billing = z.object({
  mode: z.enum(['operator', 'trusted-client']).default('operator'),
  perJobCredits: uint.default(0),
  rolling24hCredits: uint.default(0),
  rolling24hJobs: z.number().int().min(1).max(100).default(5),
  approvalMinutes: z.number().int().min(1).max(120).default(20)
}).strict();
const configSchema = z.object({
  targetUrl: z.url(),
  bindings: z.record(z.string(),z.unknown()),
  chromeChannel: z.enum(['chrome','msedge','chromium']).default('chrome'),
  browserHeadless: z.boolean().default(false),
  stateDir: z.string().min(1).optional(),
  inputDir: z.string().min(1).default('./inputs'),
  outputDir: z.string().min(1).default('./outputs'),
  allowedKinds: z.array(z.enum(kinds)).min(1).max(kinds.length).default(['image']),
  liveUiEnabled: z.boolean().default(false),
  flowWebInspection: z.boolean().default(false),
  flowWebSubmit: z.boolean().default(false),
  browserIdleSeconds: z.number().int().min(10).max(1800).default(180),
  timeoutMs: z.number().int().min(1000).max(30000).default(6000),
  policy: billing.default(() => billing.parse({}))
}).strict();
export const jobSpec = z.object({
  kind: z.enum(kinds),
  prompt: z.string().min(1).max(10000).refine(p => p.trim() !== '' && !p.includes('\x00')),
  model: choice,
  references: z.array(z.string().min(1).max(240)).max(14).default([]),
  aspectRatio: choice.optional(),
  resolution: choice.optional(),
  durationSeconds: z.number().int().min(3).max(15).optional(),
  maxCredits: uint.default(0)
}).strict().superRefine((s,c) => {
  if (s.durationSeconds != null && s.kind !== 'video') c.addIssue({code:'custom',path:['durationSeconds'],message:'Video only'});
  if (['edit','depth'].includes(s.kind) && !s.references.length) c.addIssue({code:'custom',path:['references'],message:'Requires reference input'});
  if (s.kind === 'depth' && s.model !== 'Nano Banana 3') c.addIssue({code:'custom',path:['model'],message:'Depth preview requires Nano Banana 3'});
  if (s.kind === 'depth' && s.references.length !== 1) c.addIssue({code:'custom',path:['references'],message:'Depth preview requires one reference'});
});
export const safeKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{7,119}$/);
export const jobIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const flowMediaId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
export const webResultPrompt = z.string().min(1).max(10000).refine(p => p.trim() !== '' && !p.includes('\x00'));

export function flowProject(value) {
  let u;
  try { u = new URL(value); } catch { throw fault('CONFIG','targetUrl is invalid.'); }
  const pattern = u.hostname === 'flow.google.com' ? /^\/project\/[A-Za-z0-9_-]+\/?$/
    : u.hostname === 'labs.google' ? /^\/fx\/(?:[A-Za-z-]+\/)?tools\/flow\/project\/[A-Za-z0-9_-]+\/?$/ : null;
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || !pattern?.test(u.pathname) || /\/project\/(?:new|create|undefined|null)\/?$/i.test(u.pathname)) {
    throw fault('CONFIG', 'targetUrl must be one exact HTTPS Flow project URL, without query or fragment.');
  }
  return u.href;
}
export function fault(code,message) { return Object.assign(new Error(message),{code}); }
export function safeError(error) {
  const code = error?.code;
  if (['CONFIG','BAD_REQUEST','NOT_FOUND','CONFLICT','FORBIDDEN','NOT_APPROVED','BUSY','BUDGET_LIMIT','ASSET_INVALID','LOGIN_REQUIRED','CHALLENGE_REQUIRED','RATE_LIMITED','UI_CHANGED','CREDIT_LIMIT','LOW_CONFIDENCE','DOWNLOAD_FAILED','PROFILE_BUSY','OUTPUT_INVALID','NOT_SUPPORTED','SUBMIT_UNKNOWN','WRONG_PROJECT'].includes(code)) {
    return {code,message:String(error.message).replace(/[\r\n]+/g,' ').slice(0,300)};
  }
  if (error instanceof z.ZodError) return {code:'BAD_REQUEST',message:'Invalid arguments: '+error.issues.map(i=>i.path.join('.')||'request').join(', ')};
  return {code:'INTERNAL',message:'Operation did not complete. Check local setup or run doctor. No hidden retries.'};
}
export function loadConfig(path = process.env.FLOW_CONFIG || './flow.config.json') {
  const file = resolve(path);
  let input;
  try { input = JSON.parse(readFileSync(file,'utf-8').replace(/^\uFEFF/,'')); }
  catch { throw fault('CONFIG','Cannot read the configuration JSON. See flow.config.example.json.'); }
  const c = configSchema.safeParse(input);
  if (!c.success) throw fault('CONFIG','Invalid configuration fields: '+c.error.issues.map(i=>i.path.join('.')||'root').join(', '));
  const v = c.data, base = dirname(file);
  if (v.flowWebInspection && (new URL(v.targetUrl).hostname !== 'flow.google.com' || (v.liveUiEnabled && !v.flowWebSubmit))) {
    throw fault('CONFIG','The Flow web profile requires flow.google.com. Auto-submit has its own explicit flowWebSubmit opt-in.');
  }
  if (v.flowWebSubmit && (!v.flowWebInspection || !v.liveUiEnabled ||
      !/^https:\/\/flow\.google\.com\/project\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(v.targetUrl) ||
      v.allowedKinds.length!==1 || v.allowedKinds[0]!=='image' ||
      v.policy.perJobCredits!==0 || v.policy.rolling24hCredits!==0)) {
    throw fault('CONFIG','Flow web submission requires both live opt-ins, one dedicated project UUID, image only, and both credit caps at zero.');
  }
  const stateDir = resolve(base,v.stateDir ?? join(homedir(),'.flow-local-mcp'));
  const inputDir = resolve(base,v.inputDir), outputDir = resolve(base,v.outputDir);
  const roots = [stateDir,inputDir,outputDir].map(p => {
    mkdirSync(p,{recursive:true,mode:0o700});
    return realpathSync.native(p);
  });
  const nested = (a,b) => {
    const d = relative(a,b);
    return !d || (d !== '..' && !d.startsWith('..'+sep) && !isAbsolute(d));
  };
  if (roots.some((a,i)=>roots.some((b,j)=>i!==j && nested(a,b)))) {
    throw fault('CONFIG','stateDir, inputDir, and outputDir must be separate and must not contain each other.');
  }
  if (roots.some(p => !statSync(p).isDirectory())) throw fault('CONFIG','Expected directories for state/input/output.');
  return {...v,targetUrl:flowProject(v.targetUrl),stateDir:roots[0],inputDir:roots[1],outputDir:roots[2],profileDir:join(roots[0],'browser-profile')};
}
