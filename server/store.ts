import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.ts';
import { pool, tx } from './db.ts';
import { toMarkdown, type PMNode } from './markdown.ts';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export interface Group {
  id: number;
  parentId: number | null;
  name: string;
  sortOrder: number;
  docCount: number;
}

export interface DocSummary {
  id: number;
  groupId: number;
  title: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocFull extends DocSummary {
  content: PMNode;
  version: number;
}

const iso = (d: Date) => d.toISOString();

// ---------- 그룹 ----------

export async function listGroups(): Promise<Group[]> {
  const { rows } = await pool.query(
    `select g.id, g.parent_id, g.name, g.sort_order,
            (select count(*)::int from documents d where d.group_id = g.id and d.deleted_at is null) as doc_count
       from groups g
      where g.deleted_at is null
      order by g.sort_order, g.id`,
  );
  return rows.map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, sortOrder: r.sort_order, docCount: r.doc_count }));
}

async function aliveGroup(id: number) {
  const { rows } = await pool.query('select id, parent_id from groups where id = $1 and deleted_at is null', [id]);
  if (!rows[0]) throw new HttpError(404, 'GROUP_NOT_FOUND');
  return rows[0] as { id: number; parent_id: number | null };
}

function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name.trim() : '';
  if (!s) throw new HttpError(400, 'NAME_REQUIRED');
  if (s.length > 60) throw new HttpError(400, 'NAME_TOO_LONG');
  return s;
}

export async function createGroup(parentId: number | null, name: unknown): Promise<number> {
  const n = cleanName(name);
  if (parentId !== null) {
    const p = await aliveGroup(parentId);
    if (p.parent_id !== null) throw new HttpError(400, 'DEPTH_LIMIT'); // 대그룹 → 중그룹 두 단계까지
  }
  const { rows } = await pool.query(
    `insert into groups(parent_id, name, sort_order)
     values ($1, $2, coalesce((select max(sort_order) + 1 from groups where parent_id is not distinct from $1 and deleted_at is null), 0))
     returning id`,
    [parentId, n],
  );
  return rows[0].id;
}

export async function renameGroup(id: number, name: unknown): Promise<void> {
  await aliveGroup(id);
  await pool.query('update groups set name = $2, updated_at = now() where id = $1', [id, cleanName(name)]);
}

export async function reorderGroups(parentId: number | null, ids: number[]): Promise<void> {
  await tx(async (c) => {
    for (const [i, id] of ids.entries()) {
      await c.query('update groups set sort_order = $3 where id = $1 and parent_id is not distinct from $2', [id, parentId, i]);
    }
  });
}

/** 휴지통으로: 그룹, 그 아래 중그룹, 안의 문서를 같은 시각으로 표시한다(같은 시각끼리 함께 되살린다) */
export async function deleteGroup(id: number): Promise<void> {
  await aliveGroup(id);
  await tx(async (c) => {
    const now = (await c.query('select now() as t')).rows[0].t;
    const ids = (
      await c.query('select id from groups where (id = $1 or parent_id = $1) and deleted_at is null', [id])
    ).rows.map((r) => r.id);
    await c.query('update groups set deleted_at = $2 where id = any($1)', [ids, now]);
    await c.query('update documents set deleted_at = $2 where group_id = any($1) and deleted_at is null', [ids, now]);
  });
}

export async function restoreGroup(id: number): Promise<void> {
  await tx(async (c) => {
    const g = (await c.query('select id, parent_id, deleted_at from groups where id = $1', [id])).rows[0];
    if (!g || !g.deleted_at) throw new HttpError(404, 'NOT_IN_TRASH');
    const at = g.deleted_at;
    const ids = (await c.query('select id from groups where (id = $1 or parent_id = $1) and deleted_at = $2', [id, at])).rows.map((r) => r.id);
    await c.query('update groups set deleted_at = null where id = any($1)', [ids]);
    await c.query('update documents set deleted_at = null where group_id = any($1) and deleted_at = $2', [ids, at]);
    // 위 대그룹이 휴지통에 있으면 대그룹만 함께 꺼낸다
    if (g.parent_id !== null) await c.query('update groups set deleted_at = null where id = $1', [g.parent_id]);
  });
}

// ---------- 문서 ----------

const docCols = 'id, group_id, title, sort_order, created_at, updated_at';
const toSummary = (r: any): DocSummary => ({
  id: r.id,
  groupId: r.group_id,
  title: r.title,
  sortOrder: r.sort_order,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export async function listDocs(groupId: number): Promise<DocSummary[]> {
  await aliveGroup(groupId);
  const { rows } = await pool.query(
    `select ${docCols} from documents where group_id = $1 and deleted_at is null order by sort_order, id`,
    [groupId],
  );
  return rows.map(toSummary);
}

export async function getDoc(id: number): Promise<DocFull> {
  const { rows } = await pool.query(
    `select d.${docCols.split(', ').join(', d.')}, d.content, d.version
       from documents d join groups g on g.id = d.group_id
      where d.id = $1 and d.deleted_at is null and g.deleted_at is null`,
    [id],
  );
  if (!rows[0]) throw new HttpError(404, 'DOC_NOT_FOUND');
  return { ...toSummary(rows[0]), content: rows[0].content, version: rows[0].version };
}

export async function createDoc(groupId: number, title: unknown): Promise<number> {
  const g = await aliveGroup(groupId);
  if (g.parent_id === null) throw new HttpError(400, 'DOC_NEEDS_MINOR_GROUP'); // 문서는 중그룹 안에
  const t = typeof title === 'string' ? title.trim().slice(0, 200) : '';
  const { rows } = await pool.query(
    `insert into documents(group_id, title, sort_order)
     values ($1, $2, coalesce((select max(sort_order) + 1 from documents where group_id = $1 and deleted_at is null), 0))
     returning id`,
    [groupId, t],
  );
  return rows[0].id;
}

export async function reorderDocs(groupId: number, ids: number[]): Promise<void> {
  await tx(async (c) => {
    for (const [i, id] of ids.entries()) {
      await c.query('update documents set sort_order = $3 where id = $1 and group_id = $2', [id, groupId, i]);
    }
  });
}

export async function moveDoc(id: number, groupId: number): Promise<void> {
  const g = await aliveGroup(groupId);
  if (g.parent_id === null) throw new HttpError(400, 'DOC_NEEDS_MINOR_GROUP');
  await pool.query(
    `update documents set group_id = $2, updated_at = now(),
       sort_order = coalesce((select max(sort_order) + 1 from documents where group_id = $2 and deleted_at is null), 0)
     where id = $1 and deleted_at is null`,
    [id, groupId],
  );
}

export async function deleteDoc(id: number): Promise<void> {
  const r = await pool.query('update documents set deleted_at = now() where id = $1 and deleted_at is null', [id]);
  if (!r.rowCount) throw new HttpError(404, 'DOC_NOT_FOUND');
}

export async function restoreDoc(id: number): Promise<void> {
  await tx(async (c) => {
    const d = (await c.query('select group_id from documents where id = $1 and deleted_at is not null', [id])).rows[0];
    if (!d) throw new HttpError(404, 'NOT_IN_TRASH');
    await c.query('update documents set deleted_at = null where id = $1', [id]);
    // 있던 중그룹·대그룹이 휴지통에 있으면 그룹만 함께 꺼낸다
    await c.query(
      `update groups set deleted_at = null
        where id = $1 or id = (select parent_id from groups where id = $1)`,
      [d.group_id],
    );
  });
}

export interface SaveInput {
  baseVersion: number;
  requestId: string;
  title: string;
  content: PMNode;
}

/**
 * 자동 저장. 같은 requestId를 다시 보내면 처음 결과를 그대로 돌려준다(중복 반영 없음).
 * baseVersion이 지금 판과 다르면 다른 창이 먼저 저장한 것이므로 덮어쓰지 않는다(409).
 */
export async function saveDoc(id: number, input: SaveInput): Promise<{ version: number; updatedAt: string }> {
  if (typeof input.requestId !== 'string' || input.requestId.length < 8 || input.requestId.length > 64) {
    throw new HttpError(400, 'BAD_REQUEST_ID');
  }
  if (!input.content || input.content.type !== 'doc') throw new HttpError(400, 'BAD_CONTENT');
  const title = typeof input.title === 'string' ? input.title.slice(0, 200) : '';
  const resolver = await attachmentResolver();
  const md = toMarkdown(input.content, resolver);

  return tx(async (c) => {
    const prev = (await c.query('select version, updated_at from save_requests where request_id = $1', [input.requestId])).rows[0];
    if (prev) return { version: prev.version, updatedAt: iso(prev.updated_at) };

    const cur = (await c.query('select version from documents where id = $1 and deleted_at is null for update', [id])).rows[0];
    if (!cur) throw new HttpError(404, 'DOC_NOT_FOUND');
    if (cur.version !== input.baseVersion) throw new HttpError(409, 'VERSION_CONFLICT');

    const up = (
      await c.query(
        `update documents set title = $2, content = $3, content_md = $4, version = version + 1, updated_at = now()
          where id = $1 returning version, updated_at`,
        [id, title, JSON.stringify(input.content), md],
      )
    ).rows[0];
    await c.query('insert into save_requests(request_id, document_id, version, updated_at) values ($1, $2, $3, $4)', [
      input.requestId,
      id,
      up.version,
      up.updated_at,
    ]);
    // 이전 판: 마지막 판에서 일정 시간이 지났으면 한 장 남긴다
    const last = (await c.query('select created_at from document_revisions where document_id = $1 order by created_at desc limit 1', [id])).rows[0];
    if (!last || Date.now() - new Date(last.created_at).getTime() >= config.revisionGapMinutes * 60_000) {
      await c.query('insert into document_revisions(document_id, version, title, content) values ($1, $2, $3, $4)', [
        id,
        up.version,
        title,
        JSON.stringify(input.content),
      ]);
    }
    return { version: up.version, updatedAt: iso(up.updated_at) };
  });
}

// ---------- 휴지통 ----------

export async function listTrash() {
  const groups = (
    await pool.query(
      `select g.id, g.parent_id, g.name, g.deleted_at, p.name as parent_name
         from groups g left join groups p on p.id = g.parent_id
        where g.deleted_at is not null
          and (g.parent_id is null or p.deleted_at is null or p.deleted_at <> g.deleted_at)
        order by g.deleted_at desc`,
    )
  ).rows.map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, parentName: r.parent_name, deletedAt: iso(r.deleted_at) }));
  const docs = (
    await pool.query(
      `select d.id, d.title, d.deleted_at, g.name as group_name, p.name as parent_name
         from documents d join groups g on g.id = d.group_id left join groups p on p.id = g.parent_id
        where d.deleted_at is not null and (g.deleted_at is null or g.deleted_at <> d.deleted_at)
        order by d.deleted_at desc`,
    )
  ).rows.map((r) => ({ id: r.id, title: r.title, groupName: r.group_name, parentName: r.parent_name, deletedAt: iso(r.deleted_at) }));
  return { groups, docs };
}

// ---------- 첨부 ----------

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
};

export interface Attachment {
  id: number;
  url: string;
  name: string;
  mime: string;
  size: number;
}

const attachUrl = (id: number, name: string) => `/files/${id}/${encodeURIComponent(name)}`;

export async function saveAttachment(buf: Buffer, originalName: string, mime: string, docId: number | null): Promise<Attachment> {
  if (buf.length === 0) throw new HttpError(400, 'EMPTY_FILE');
  const name = (originalName || 'file').replace(/[\\/\0]/g, '_').slice(0, 200);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const found = (await pool.query('select id, original_name, mime, size from attachments where sha256 = $1', [sha])).rows[0];
  if (found) return { id: found.id, url: attachUrl(found.id, found.original_name), name: found.original_name, mime: found.mime, size: found.size };

  const ext = (path.extname(name).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '') || EXT_BY_MIME[mime] || 'bin').slice(0, 10);
  const d = new Date();
  const rel = path.join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), `${sha.slice(0, 20)}.${ext}`);
  const abs = path.join(config.uploadDir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, buf);
  const { rows } = await pool.query(
    `insert into attachments(document_id, original_name, stored_path, mime, size, sha256)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (sha256) do update set sha256 = excluded.sha256
     returning id, original_name, mime, size`,
    [docId, name, rel, mime || 'application/octet-stream', buf.length, sha],
  );
  const r = rows[0];
  return { id: r.id, url: attachUrl(r.id, r.original_name), name: r.original_name, mime: r.mime, size: r.size };
}

export async function getAttachment(id: number): Promise<{ abs: string; mime: string; name: string }> {
  const r = (await pool.query('select stored_path, mime, original_name from attachments where id = $1', [id])).rows[0];
  if (!r) throw new HttpError(404, 'FILE_NOT_FOUND');
  return { abs: path.join(config.uploadDir, r.stored_path), mime: r.mime, name: r.original_name };
}

/** md에 적을 때 /files/12/이름 → 디스크 절대 경로(AI가 그 경로로 연다) */
export async function attachmentResolver(): Promise<(href: string) => string> {
  const map = new Map<number, string>();
  for (const r of (await pool.query('select id, stored_path from attachments')).rows) {
    map.set(r.id, path.join(config.uploadDir, r.stored_path));
  }
  return (href: string) => {
    const m = /^\/files\/(\d+)\//.exec(href);
    return m ? (map.get(Number(m[1])) ?? href) : href;
  };
}
