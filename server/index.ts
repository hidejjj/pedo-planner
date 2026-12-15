import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { startBackupTimer } from './backup.ts';
import { config, ROOT } from './config.ts';
import { migrate, pool } from './db.ts';
import { exportAll, flushPending, scheduleExport } from './exporter.ts';
import * as store from './store.ts';
import { HttpError } from './store.ts';

const app = express();
app.disable('x-powered-by');
app.use('/api', express.json({ limit: '20mb' }));

const num = (v: unknown, code = 'BAD_ID'): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, code);
  return n;
};
const ids = (v: unknown): number[] => {
  if (!Array.isArray(v)) throw new HttpError(400, 'BAD_IDS');
  return v.map((x) => num(x, 'BAD_IDS'));
};
type H = (req: Request, res: Response) => Promise<unknown>;
const wrap = (h: H) => (req: Request, res: Response, next: NextFunction) => h(req, res).catch(next);
/** 바뀌는 요청은 끝난 뒤 md 내보내기를 예약한다 */
const change = (h: H) =>
  wrap(async (req, res) => {
    await h(req, res);
    scheduleExport();
  });

// ---------- 그룹 ----------
app.get('/api/groups', wrap(async (_req, res) => res.json({ groups: await store.listGroups() })));
app.post(
  '/api/groups',
  change(async (req, res) => {
    const parentId = req.body?.parentId == null ? null : num(req.body.parentId);
    res.json({ id: await store.createGroup(parentId, req.body?.name) });
  }),
);
app.patch('/api/groups/:id', change(async (req, res) => res.json(await store.renameGroup(num(req.params.id), req.body?.name) ?? { ok: true })));
app.post(
  '/api/groups/reorder',
  change(async (req, res) => {
    const parentId = req.body?.parentId == null ? null : num(req.body.parentId);
    await store.reorderGroups(parentId, ids(req.body?.ids));
    res.json({ ok: true });
  }),
);
app.delete('/api/groups/:id', change(async (req, res) => res.json((await store.deleteGroup(num(req.params.id))) ?? { ok: true })));

// ---------- 문서 ----------
app.get('/api/groups/:id/docs', wrap(async (req, res) => res.json({ docs: await store.listDocs(num(req.params.id)) })));
app.post('/api/groups/:id/docs', change(async (req, res) => res.json({ id: await store.createDoc(num(req.params.id), req.body?.title) })));
app.post(
  '/api/docs/reorder',
  change(async (req, res) => {
    await store.reorderDocs(num(req.body?.groupId), ids(req.body?.ids));
    res.json({ ok: true });
  }),
);
app.get('/api/docs/:id', wrap(async (req, res) => res.json(await store.getDoc(num(req.params.id)))));
app.put(
  '/api/docs/:id',
  change(async (req, res) => {
    const b = req.body ?? {};
    res.json(await store.saveDoc(num(req.params.id), { baseVersion: Number(b.baseVersion), requestId: b.requestId, title: b.title, content: b.content }));
  }),
);
app.post('/api/docs/:id/move', change(async (req, res) => res.json((await store.moveDoc(num(req.params.id), num(req.body?.groupId))) ?? { ok: true })));
app.delete('/api/docs/:id', change(async (req, res) => res.json((await store.deleteDoc(num(req.params.id))) ?? { ok: true })));

// ---------- 휴지통 ----------
app.get('/api/trash', wrap(async (_req, res) => res.json(await store.listTrash())));
app.post('/api/trash/groups/:id/restore', change(async (req, res) => res.json((await store.restoreGroup(num(req.params.id))) ?? { ok: true })));
app.post('/api/trash/docs/:id/restore', change(async (req, res) => res.json((await store.restoreDoc(num(req.params.id))) ?? { ok: true })));

// ---------- 첨부 ----------
app.post(
  '/api/attachments',
  express.raw({ type: () => true, limit: `${config.uploadMaxMb}mb` }),
  wrap(async (req, res) => {
    const name = decodeURIComponent(String(req.header('x-file-name') ?? 'file'));
    const docId = req.query.docId ? num(req.query.docId) : null;
    const mime = String(req.header('content-type') ?? 'application/octet-stream').split(';')[0]!;
    res.json(await store.saveAttachment(req.body as Buffer, name, mime, docId));
  }),
);
app.get(
  '/files/:id/:name',
  wrap(async (req, res) => {
    const f = await store.getAttachment(num(req.params.id));
    res.type(f.mime);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    if (!f.mime.startsWith('image/')) res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.sendFile(f.abs);
  }),
);

// ---------- 빌드된 화면(npm run build 뒤 npm start) ----------
const dist = path.join(ROOT, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/|files\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code });
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE' });
  console.error(err);
  res.status(500).json({ error: 'SERVER_ERROR' });
});

await migrate();
await exportAll();
const backupTimer = startBackupTimer();
const server = app.listen(config.port, config.host, () => {
  console.log(`[기획 편집기] 서버 http://${config.host}:${config.port}  (화면: npm run dev:web → http://127.0.0.1:5190)`);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(backupTimer);
  server.close();
  await flushPending();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
