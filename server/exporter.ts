import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { config, ROOT } from './config.ts';
import { pool } from './db.ts';

const run = promisify(execFile);

/**
 * content/<대그룹>/<중그룹>/<문서제목>.md 로 내보낸다. AI는 이 폴더를 읽는다.
 * 언제나 DB 전체를 기준으로 다시 맞춘다(이름 바꾸기·옮기기·삭제가 저절로 반영된다).
 * 내용이 같은 파일은 다시 쓰지 않는다.
 */

const README = `# 기획 원문 (자동 내보내기)

이 폴더는 기획 편집기(pedo-planner)가 문서를 저장할 때마다 자동으로 다시 쓴다.
**직접 고치지 않는다.** 다음 저장 때 덮어쓰인다. 원본은 편집기 DB다.

경로: \`<대그룹>/<중그룹>/<문서제목>.md\`

## 읽기 규칙 (확정과 철회 구분)

- **✅가 붙은 항목만 확정**이다. 글머리 항목에 붙으면 그 아래 하위 항목까지 포함한다.
- **~~취소선~~은 철회된 안**이다. 구현하지 않는다.
- 🚫 취소·금지 · 🔄 진행중 · ⏳ 대기 · ❓ 미정 · ⚠️ 확인 필요 · 📌 결정 필요
- **표시가 없는 내용은 결정 전 의견**이다. 확정으로 다루거나 구현하지 않고 사용자에게 확인한다.
- 그림·첨부 경로는 편집기의 첨부 원본(디스크 절대 경로)이다.
`;

function safeName(s: string): string {
  const t = s
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\0]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80);
  return t;
}

function fmt(d: Date): string {
  const p = new Intl.DateTimeFormat('sv-SE', {
    timeZone: config.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
  return p; // 2026-12-15 10:21
}

/** 같은 폴더 안에서 겹치는 이름에는 번호를 붙인다 */
function uniqueNames<T extends { id: number }>(items: T[], name: (x: T) => string): Map<number, string> {
  const seen = new Map<string, number>();
  for (const it of items) {
    const n = name(it).toLowerCase();
    seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  const out = new Map<number, string>();
  for (const it of items) {
    const n = name(it);
    out.set(it.id, (seen.get(n.toLowerCase()) ?? 0) > 1 ? `${n} (${it.id})` : n);
  }
  return out;
}

export async function exportAll(): Promise<{ written: number; removed: number }> {
  const groups = (await pool.query('select id, parent_id, name from groups where deleted_at is null order by sort_order, id')).rows as {
    id: number;
    parent_id: number | null;
    name: string;
  }[];
  const docs = (
    await pool.query(
      'select id, group_id, title, content_md, created_at, updated_at from documents where deleted_at is null order by sort_order, id',
    )
  ).rows as { id: number; group_id: number; title: string; content_md: string; created_at: Date; updated_at: Date }[];

  const majors = groups.filter((g) => g.parent_id === null);
  const majorNames = uniqueNames(majors, (g) => safeName(g.name) || `대그룹 ${g.id}`);
  const want = new Map<string, string>();
  want.set('README.md', README);

  for (const mj of majors) {
    const minors = groups.filter((g) => g.parent_id === mj.id);
    const minorNames = uniqueNames(minors, (g) => safeName(g.name) || `중그룹 ${g.id}`);
    for (const mn of minors) {
      const list = docs.filter((d) => d.group_id === mn.id);
      const docNames = uniqueNames(list, (d) => safeName(d.title) || `제목 없음 ${d.id}`);
      for (const d of list) {
        const rel = path.join(majorNames.get(mj.id)!, minorNames.get(mn.id)!, `${docNames.get(d.id)}.md`);
        const title = d.title.trim() || '제목 없음';
        const head = `# ${title}\n\n> ${mj.name} › ${mn.name} · 작성 ${fmt(d.created_at)} · 수정 ${fmt(d.updated_at)}\n\n`;
        want.set(rel.normalize('NFC'), head + (d.content_md || ''));
      }
    }
  }

  let written = 0;
  for (const [rel, text] of want) {
    const abs = path.join(config.contentDir, rel);
    const old = await fs.readFile(abs, 'utf8').catch(() => null);
    if (old === text) continue;
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
    written++;
  }

  // 남은 옛 파일·빈 폴더 정리
  let removed = 0;
  const walk = async (dir: string): Promise<boolean> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    let empty = true;
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (await walk(abs)) await fs.rmdir(abs).catch(() => {});
        else empty = false;
      } else if (e.name.endsWith('.md')) {
        const rel = path.relative(config.contentDir, abs).normalize('NFC');
        if (!want.has(rel)) {
          await fs.unlink(abs);
          removed++;
        } else empty = false;
      } else if (e.name === '.DS_Store') {
        await fs.unlink(abs).catch(() => {});
      } else empty = false;
    }
    return empty;
  };
  await fs.mkdir(config.contentDir, { recursive: true });
  await walk(config.contentDir);

  if (written || removed) scheduleCommit();
  return { written, removed };
}

// ---------- 저장 뒤 내보내기 예약 ----------

let exportTimer: NodeJS.Timeout | null = null;
let exporting: Promise<unknown> = Promise.resolve();

/** 저장이 몰려도 잠깐 모아서 한 번만 내보낸다 */
export function scheduleExport(delayMs = 1500): void {
  if (exportTimer) clearTimeout(exportTimer);
  exportTimer = setTimeout(() => {
    exportTimer = null;
    exporting = exporting.then(() => exportAll()).catch((e) => console.error('[내보내기] 실패', e));
  }, delayMs);
}

// ---------- content/ 자동 커밋 ----------

let commitTimer: NodeJS.Timeout | null = null;

function scheduleCommit(): void {
  if (config.autoCommitMinutes <= 0) return;
  if (commitTimer) clearTimeout(commitTimer);
  commitTimer = setTimeout(() => {
    commitTimer = null;
    commitContent().catch((e) => console.error('[자동 커밋] 실패', e?.message ?? e));
  }, config.autoCommitMinutes * 60_000);
}

/** content/만 커밋한다(코드 변경은 건드리지 않는다). 바뀐 것이 없으면 아무것도 안 한다 */
export async function commitContent(): Promise<string | null> {
  const rel = path.relative(ROOT, config.contentDir);
  if (rel.startsWith('..')) return null; // 저장소 밖으로 내보내는 설정이면 커밋하지 않는다
  const git = (...args: string[]) => run('git', ['-C', ROOT, '-c', 'core.quotepath=false', ...args]);
  try {
    await git('rev-parse', '--is-inside-work-tree');
  } catch {
    return null;
  }
  await git('add', '-A', '--', rel);
  const { stdout } = await git('diff', '--cached', '--name-only', '--', rel);
  const files = stdout.split('\n').filter(Boolean);
  if (files.length === 0) return null;
  const names = files.map((f) => path.relative(rel, f).replace(/\.md$/, ''));
  const msg = `문서: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}건` : ''}`;
  await git('commit', '-q', '-m', msg, '--', rel);
  console.log(`[자동 커밋] ${msg}`);
  return msg;
}

/** 서버를 끌 때 남은 내보내기·커밋을 마친다 */
export async function flushPending(): Promise<void> {
  if (exportTimer) {
    clearTimeout(exportTimer);
    exportTimer = null;
    await exportAll().catch(() => {});
  }
  await exporting;
  if (commitTimer) {
    clearTimeout(commitTimer);
    commitTimer = null;
    await commitContent().catch(() => {});
  }
}
