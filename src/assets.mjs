import { createHash } from 'node:crypto';
import { open, realpath, writeFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, extname, join, relative, isAbsolute, sep } from 'node:path';
import { fault } from './config.mjs';

export const sha = (text) => createHash('sha256').update(text).digest('hex');
const limit = 12*1024*1024;
const overall = 64*1024*1024;
const valid = (e,b) => (e === '.png' && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
  || (['.jpg','.jpeg'].includes(e) && b[0] === 255 && b[1] === 216 && b[2] === 255)
  || (e === '.webp' && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP');
const within = (root,p) => { const d=relative(root,p); return d && d!=='..' && !d.startsWith('..'+sep) && !isAbsolute(d); };

export async function refsFor(root,names,staging) {
  const result=[]; let used=0;
  for (const name of names) {
    if (isAbsolute(name) || name.split(/[\\/]/).some(p=>p === '.' || p === '..' || !p || /[<>:"|?*\x00-\x1f]/.test(p))) throw fault('ASSET_INVALID','Use a relative PNG/JPEG/WebP path inside the input directory.');
    let file;
    try {
      const real=await realpath(join(root,name));
      if (!within(root,real) || !(await stat(real)).isFile()) throw Error('outside');
      file=await open(real,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
      const info=await file.stat();
      if (!info.isFile() || !info.size || info.size>limit || used+info.size>overall) throw Error('limits');
      const b=Buffer.alloc(info.size+1);
      let at=0;
      while(at<b.length) { const {bytesRead}=await file.read(b,at,b.length-at,at); if(!bytesRead) break; at+=bytesRead; }
      if (at!==info.size) throw Error('size changed');
      const bytes=b.subarray(0,at);
      const ext=extname(basename(name)).toLowerCase();
      if(!valid(ext,bytes)) throw Error('format');
      used+=at;
      const staged=staging?join(staging,String(result.length+1)+ext):undefined;
      if (staged) await writeFile(staged,bytes,{flag:'wx',mode:0o600});
      result.push({name,hash:sha(bytes),bytes:at,staged});
    } catch {
      throw fault('ASSET_INVALID','Reference is not a readable, contained PNG/JPEG/WebP or exceeds 12 MiB per file / 64 MiB total.');
    } finally { await file?.close(); }
  }
  return result;
}
