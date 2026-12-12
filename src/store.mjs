import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fault } from './config.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, spec_hash TEXT NOT NULL, prompt_hash TEXT NOT NULL,
 project_hash TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, ref_count INTEGER NOT NULL,
 max_credits INTEGER NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL,
 approved INTEGER, owner_pid INTEGER, attempt INTEGER, quoted INTEGER, baseline TEXT, card_id TEXT, note TEXT,
 route TEXT NOT NULL DEFAULT 'generic', receipt_at INTEGER
);
CREATE INDEX IF NOT EXISTS recent_flow_attempts ON jobs(attempt);
CREATE TABLE IF NOT EXISTS browser_lock (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, pid INTEGER NOT NULL);
`;

export function openStore(dir,{clock=Date.now}={}) {
  const db = new DatabaseSync(join(dir,'jobs.sqlite'));
  db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; '+schema);
  // Migrate legacy ledgers without dropping plans or uncertain attempts. Serialise check+ALTER.
  try {
    db.exec('BEGIN IMMEDIATE');
    const columns=new Set(db.prepare('PRAGMA table_info(jobs)').all().map(c=>c.name));
    if(!columns.has('route')) db.exec("ALTER TABLE jobs ADD COLUMN route TEXT NOT NULL DEFAULT 'generic'");
    if(!columns.has('receipt_at')) db.exec('ALTER TABLE jobs ADD COLUMN receipt_at INTEGER');
    db.exec('COMMIT');
  } catch(e) {try{db.exec('ROLLBACK');}finally{db.close();}throw e;}
  const now=()=>clock();
  const get=id=>db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  const update=(sql,...args)=>db.prepare(sql).run(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return {db, get, update, one, tx, now, close:()=>db.close()};
}
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid<1) return false;
  try { process.kill(pid,0); return true; } catch(e) { return e.code!=='ESRCH'; }
}
export function reserve(store,projectHash,id,credits,policy) {
  const {attempts,used}=store.one('SELECT count(*) attempts, coalesce(sum(quoted),0) used FROM jobs WHERE attempt>? AND project_hash=?',store.now()-86400000,projectHash);
  if(attempts>=policy.rolling24hJobs || used+credits>policy.rolling24hCredits)
    throw fault('BUDGET_LIMIT','This would exceed the local rolling 24-hour job or credit limit.');
  store.update("UPDATE jobs SET state='submitting', quoted=?, attempt=? WHERE id=?",credits,store.now(),id);
}
