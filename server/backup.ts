import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.ts';

const run = promisify(execFile);
const DAY = 24 * 3600_000;

/**
 * DB 백업: 서버가 켜져 있는 동안 한 시간마다 확인해, 마지막 백업이 하루 넘었으면 pg_dump 한다.
 * 첨부 원본(var/uploads)은 지우지 않고 쌓기만 하므로 폴더째 복사하면 된다.
 */
export async function backupIfDue(): Promise<string | null> {
  await fs.mkdir(config.backupDir, { recursive: true });
  const files = (await fs.readdir(config.backupDir)).filter((f) => f.endsWith('.dump')).sort();
  const last = files.at(-1);
  if (last) {
    const st = await fs.stat(path.join(config.backupDir, last));
    if (Date.now() - st.mtimeMs < DAY) return null;
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const out = path.join(config.backupDir, `pedo_planner-${stamp}.dump`);
  await run('pg_dump', ['--format=custom', `--file=${out}`, config.databaseUrl]);
  const all = (await fs.readdir(config.backupDir)).filter((f) => f.endsWith('.dump')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - config.backupKeep))) {
    await fs.unlink(path.join(config.backupDir, old)).catch(() => {});
  }
  console.log(`[백업] ${out}`);
  return out;
}

export function startBackupTimer(): NodeJS.Timeout {
  const tick = () => backupIfDue().catch((e) => console.error('[백업] 실패', e?.message ?? e));
  tick();
  return setInterval(tick, 3600_000);
}
