import type { Editor } from '@tiptap/core';
import { api, ApiError, errText, type DocFull, type Group } from './api.ts';
import { createEditor, openStatusPalette, pickAndInsertFiles } from './editor.ts';
import { el, fmtTime, inlineInput, popupMenu, sortable, toast } from './ui.ts';
import './style.css';

// ---------- 상태 ----------

type Route =
  | { kind: 'home' }
  | { kind: 'major'; majorId: number }
  | { kind: 'minor'; majorId: number; minorId: number }
  | { kind: 'doc'; docId: number }
  | { kind: 'trash' };

let groups: Group[] = [];
let session: DocSession | null = null;
let renderSeq = 0;

const $top = document.getElementById('top')!;
const $nav = document.getElementById('nav')!;
const $ctx = document.getElementById('ctx')!;
const $main = document.getElementById('main')!;

const majors = () => groups.filter((g) => g.parentId === null).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
const minorsOf = (id: number) => groups.filter((g) => g.parentId === id).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
const group = (id: number) => groups.find((g) => g.id === id);

function parseRoute(): Route {
  const p = location.pathname.split('/').filter(Boolean);
  if (p[0] === 'g' && p[1]) return p[2] ? { kind: 'minor', majorId: +p[1], minorId: +p[2] } : { kind: 'major', majorId: +p[1] };
  if (p[0] === 'd' && p[1]) return { kind: 'doc', docId: +p[1] };
  if (p[0] === 'trash') return { kind: 'trash' };
  return { kind: 'home' };
}

export function go(path: string, replace = false) {
  if (location.pathname === path) return void render();
  replace ? history.replaceState(null, '', path) : history.pushState(null, '', path);
  void render();
}
window.addEventListener('popstate', () => void render());

async function reloadGroups() {
  groups = await api.groups();
}

// ---------- 화면 그리기 ----------

async function render() {
  const seq = ++renderSeq;
  const route = parseRoute();
  if (session && !(route.kind === 'doc' && route.docId === session.id)) {
    const s = session;
    session = null;
    await s.close();
  }
  if (seq !== renderSeq) return;

  if (route.kind === 'home') {
    const first = majors()[0];
    if (first) return go(`/g/${first.id}`, true);
  }

  let doc: DocFull | null = null;
  let activeMajor: number | null = null;
  let activeMinor: number | null = null;
  if (route.kind === 'major') activeMajor = route.majorId;
  if (route.kind === 'minor') [activeMajor, activeMinor] = [route.majorId, route.minorId];
  if (route.kind === 'doc') {
    if (session?.id === route.docId) {
      activeMinor = session.groupId;
    } else {
      try {
        doc = await api.doc(route.docId);
      } catch (e) {
        if (seq !== renderSeq) return;
        renderNav(null, null);
        $ctx.replaceChildren();
        $main.replaceChildren(el('div', { class: 'empty' }, e instanceof ApiError && e.status === 404 ? '문서가 없거나 휴지통에 있습니다.' : errText(e)));
        return;
      }
      if (seq !== renderSeq) return;
      activeMinor = doc.groupId;
    }
    activeMajor = group(activeMinor)?.parentId ?? null;
  }

  renderNav(activeMajor, activeMinor);
  if (route.kind === 'doc') {
    if (doc) {
      $ctx.replaceChildren();
      $main.replaceChildren();
      session = new DocSession(doc);
    } else session?.renderBar();
    return;
  }
  $ctx.replaceChildren();
  if (route.kind === 'trash') return renderTrash(seq);
  if (route.kind === 'minor') return renderDocList(seq, route.majorId, route.minorId);
  if (route.kind === 'major') return renderMajor(route.majorId);
  renderHome();
}

// ---------- 위쪽 탐색줄(대그룹·중그룹, 늘 보인다) ----------

function renderNav(activeMajor: number | null, activeMinor: number | null) {
  const row1 = el('div', { class: 'row row1' });
  const tabs1 = el('div', { class: 'tabs' });
  for (const g of majors()) tabs1.append(tab(g, g.id === activeMajor, `/g/${g.id}`));
  const add1 = el('span', { class: 'add-slot' }, addButton('+ 대그룹', '대그룹 이름', (name) => addGroup(null, name)));
  tabs1.append(add1);
  sortable(tabs1, '.tab', (ids) => reorderGroups(null, ids), 'x');
  row1.append(
    tabs1,
    el(
      'button',
      { class: 'icon-btn trash-btn' + (parseRoute().kind === 'trash' ? ' on' : ''), type: 'button', title: '휴지통', onclick: () => go('/trash') },
      '🗑',
    ),
  );

  const row2 = el('div', { class: 'row row2' });
  if (activeMajor !== null && group(activeMajor)) {
    const tabs2 = el('div', { class: 'tabs' });
    for (const g of minorsOf(activeMajor)) tabs2.append(tab(g, g.id === activeMinor, `/g/${activeMajor}/${g.id}`, true));
    tabs2.append(el('span', { class: 'add-slot' }, addButton('+ 중그룹', '중그룹 이름', (name) => addGroup(activeMajor, name))));
    sortable(tabs2, '.tab', (ids) => reorderGroups(activeMajor, ids), 'x');
    row2.append(tabs2);
  }
  $nav.replaceChildren(row1, row2);
}

function tab(g: Group, active: boolean, href: string, minor = false) {
  const name = el('span', { class: 'tab-name' }, g.name);
  const more = el('button', { type: 'button', class: 'tab-more', title: '더보기' }, '⋯');
  const t = el(
    'div',
    { class: `tab ${minor ? 'tab-minor' : 'tab-major'}${active ? ' on' : ''}`, draggable: 'true', 'data-id': g.id },
    name,
    minor && g.docCount ? el('span', { class: 'tab-count' }, String(g.docCount)) : null,
    more,
  );
  const menu = () =>
    popupMenu(more, [
      ['이름 바꾸기', () => inlineInput(name, g.name, async (v) => void (await renameGroup(g.id, v)))],
      ['휴지통으로', () => void removeGroup(g), 'danger'],
    ]);
  t.onclick = (ev) => {
    if ((ev.target as HTMLElement).closest('.tab-more, input')) return;
    go(href);
  };
  more.onclick = (ev) => {
    ev.stopPropagation();
    menu();
  };
  t.oncontextmenu = (ev) => {
    ev.preventDefault();
    menu();
  };
  return t;
}

function addButton(label: string, placeholder: string, onAdd: (name: string) => Promise<void>) {
  const b = el('button', { type: 'button', class: 'add-btn' }, label);
  b.onclick = () => inlineInput(b.parentElement!, '', onAdd, placeholder);
  return b;
}

async function addGroup(parentId: number | null, name: string) {
  try {
    const { id } = await api.createGroup(parentId, name);
    await reloadGroups();
    go(parentId === null ? `/g/${id}` : `/g/${parentId}/${id}`);
  } catch (e) {
    toast(errText(e));
    void render();
  }
}

async function renameGroup(id: number, name: string) {
  try {
    await api.renameGroup(id, name);
    await reloadGroups();
  } catch (e) {
    toast(errText(e));
  }
  void render();
}

async function reorderGroups(parentId: number | null, ids: number[]) {
  try {
    await api.reorderGroups(parentId, ids);
    await reloadGroups();
  } catch (e) {
    toast(errText(e));
    void render();
  }
}

async function removeGroup(g: Group) {
  const kids = g.parentId === null ? minorsOf(g.id) : [];
  const docs = g.docCount + kids.reduce((s, k) => s + k.docCount, 0);
  const what = [kids.length ? `중그룹 ${kids.length}개` : '', docs ? `문서 ${docs}개` : ''].filter(Boolean).join('와 ');
  if (!confirm(`‘${g.name}’${what ? `(${what} 포함)` : ''}을 휴지통으로 옮길까요?`)) return;
  try {
    await api.deleteGroup(g.id);
    await reloadGroups();
    const r = parseRoute();
    const gone = (r.kind === 'major' && r.majorId === g.id) || (r.kind === 'minor' && (r.minorId === g.id || r.majorId === g.id)) || (r.kind === 'doc' && session && (session.groupId === g.id || group(session.groupId) === undefined));
    if (gone) go(g.parentId === null ? '/' : `/g/${g.parentId}`);
    else void render();
    toast('휴지통으로 옮겼습니다.');
  } catch (e) {
    toast(errText(e));
  }
}

// ---------- 내용 영역 ----------

function renderHome() {
  $main.replaceChildren(
    el('div', { class: 'empty' }, el('p', {}, '대그룹이 없습니다.'), addButtonBig('+ 대그룹 만들기', '대그룹 이름', (n) => addGroup(null, n))),
  );
}

function addButtonBig(label: string, placeholder: string, onAdd: (name: string) => Promise<void>) {
  const slot = el('div', { class: 'big-add' });
  const b = el('button', { type: 'button', class: 'primary' }, label);
  b.onclick = () => inlineInput(slot, '', onAdd, placeholder);
  slot.append(b);
  return slot;
}

function renderMajor(majorId: number) {
  const mj = group(majorId);
  if (!mj) return $main.replaceChildren(el('div', { class: 'empty' }, '없는 대그룹입니다.'));
  const minors = minorsOf(majorId);
  if (!minors.length) {
    return $main.replaceChildren(
      el('div', { class: 'empty' }, el('p', {}, `‘${mj.name}’에 중그룹이 없습니다.`), addButtonBig('+ 중그룹 만들기', '중그룹 이름', (n) => addGroup(majorId, n))),
    );
  }
  $main.replaceChildren(
    el(
      'div',
      { class: 'page' },
      el('h1', { class: 'page-title' }, mj.name),
      el(
        'div',
        { class: 'cards' },
        ...minors.map((m) =>
          el(
            'button',
            { type: 'button', class: 'card', onclick: () => go(`/g/${majorId}/${m.id}`) },
            el('span', { class: 'card-name' }, m.name),
            el('span', { class: 'card-sub' }, `문서 ${m.docCount}개`),
          ),
        ),
      ),
    ),
  );
}

async function renderDocList(seq: number, majorId: number, minorId: number) {
  const mn = group(minorId);
  const mj = group(majorId);
  if (!mn || !mj || mn.parentId !== majorId) return $main.replaceChildren(el('div', { class: 'empty' }, '없는 중그룹입니다.'));
  let docs;
  try {
    docs = await api.docs(minorId);
  } catch (e) {
    return $main.replaceChildren(el('div', { class: 'empty' }, errText(e)));
  }
  if (seq !== renderSeq) return;

  const newDoc = async () => {
    try {
      const { id } = await api.createDoc(minorId);
      await reloadGroups();
      go(`/d/${id}`);
    } catch (e) {
      toast(errText(e));
    }
  };

  const list = el('div', { class: 'doc-list' });
  for (const d of docs) {
    const more = el('button', { type: 'button', class: 'row-more', title: '더보기' }, '⋯');
    const row = el(
      'div',
      { class: 'doc-row', draggable: 'true', 'data-id': d.id, onclick: (ev: MouseEvent) => !(ev.target as HTMLElement).closest('.row-more') && go(`/d/${d.id}`) },
      el('span', { class: 'doc-row-title' + (d.title ? '' : ' untitled') }, d.title || '제목 없음'),
      el('span', { class: 'doc-row-time' }, el('span', { class: 'lbl' }, '수정 '), fmtTime(d.updatedAt)),
      el('span', { class: 'doc-row-time dim' }, el('span', { class: 'lbl' }, '작성 '), fmtTime(d.createdAt)),
      more,
    );
    more.onclick = (ev) => {
      ev.stopPropagation();
      popupMenu(more, [
        ['다른 중그룹으로 옮기기', () => moveDocMenu(more, d.id, minorId)],
        [
          '휴지통으로',
          async () => {
            try {
              await api.deleteDoc(d.id);
              await reloadGroups();
              void render();
              toast('휴지통으로 옮겼습니다.');
            } catch (e) {
              toast(errText(e));
            }
          },
          'danger',
        ],
      ]);
    };
    list.append(row);
  }
  sortable(
    list,
    '.doc-row',
    async (ids) => {
      try {
        await api.reorderDocs(minorId, ids);
      } catch (e) {
        toast(errText(e));
        void render();
      }
    },
    'y',
  );

  $main.replaceChildren(
    el(
      'div',
      { class: 'page' },
      el(
        'div',
        { class: 'page-head' },
        el(
          'div',
          { class: 'crumbs' },
          el('a', { href: `/g/${majorId}`, onclick: (ev: MouseEvent) => (ev.preventDefault(), go(`/g/${majorId}`)) }, mj.name),
          el('span', { class: 'sep' }, '›'),
          el('span', { class: 'here' }, mn.name),
        ),
        el('button', { type: 'button', class: 'primary', onclick: newDoc }, '+ 새 문서'),
      ),
      docs.length ? list : el('div', { class: 'empty small' }, '문서가 없습니다.'),
    ),
  );
}

function moveDocMenu(anchor: HTMLElement, docId: number, fromGroup: number) {
  const items: [string, () => void][] = [];
  for (const mj of majors())
    for (const mn of minorsOf(mj.id))
      if (mn.id !== fromGroup)
        items.push([
          `${mj.name} › ${mn.name}`,
          async () => {
            try {
              await api.moveDoc(docId, mn.id);
              await reloadGroups();
              void render();
              toast(`‘${mj.name} › ${mn.name}’로 옮겼습니다.`);
            } catch (e) {
              toast(errText(e));
            }
          },
        ]);
  if (!items.length) return toast('옮길 다른 중그룹이 없습니다.');
  setTimeout(() => popupMenu(anchor, items));
}

async function renderTrash(seq: number) {
  let t;
  try {
    t = await api.trash();
  } catch (e) {
    return $main.replaceChildren(el('div', { class: 'empty' }, errText(e)));
  }
  if (seq !== renderSeq) return;
  const restore = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
      await reloadGroups();
      void render();
      toast('되살렸습니다.');
    } catch (e) {
      toast(errText(e));
    }
  };
  const rows = [
    ...t.groups.map((g) =>
      el(
        'div',
        { class: 'trash-row' },
        el('span', { class: 'trash-kind' }, g.parentId === null ? '대그룹' : '중그룹'),
        el('span', { class: 'trash-name' }, g.parentName ? `${g.parentName} › ${g.name}` : g.name),
        el('span', { class: 'dim' }, fmtTime(g.deletedAt)),
        el('button', { type: 'button', class: 'ghost', onclick: restore(() => api.restoreGroup(g.id)) }, '되살리기'),
      ),
    ),
    ...t.docs.map((d) =>
      el(
        'div',
        { class: 'trash-row' },
        el('span', { class: 'trash-kind' }, '문서'),
        el('span', { class: 'trash-name' }, `${d.parentName ? d.parentName + ' › ' : ''}${d.groupName} › ${d.title || '제목 없음'}`),
        el('span', { class: 'dim' }, fmtTime(d.deletedAt)),
        el('button', { type: 'button', class: 'ghost', onclick: restore(() => api.restoreDoc(d.id)) }, '되살리기'),
      ),
    ),
  ];
  $main.replaceChildren(
    el('div', { class: 'page' }, el('h1', { class: 'page-title' }, '휴지통'), rows.length ? el('div', { class: 'trash-list' }, ...rows) : el('div', { class: 'empty small' }, '비어 있습니다.')),
  );
}

// ---------- 문서 보기·자동 저장 ----------

const SAVE_DELAY = 1000;

class DocSession {
  id: number;
  groupId: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  editor: Editor;
  titleInput: HTMLInputElement;
  status = el('span', { class: 'save-status' });
  meta = el('div', { class: 'doc-meta' });
  toc = el('nav', { class: 'toc' });
  tableTools = el('div', { class: 'tools table-tools' });
  dirty = false;
  conflict = false;
  closed = false;
  timer: number | undefined;
  tocTimer: number | undefined;
  saving: Promise<void> | null = null;
  pending: { requestId: string; body: { baseVersion: number; title: string; content: unknown } } | null = null;

  constructor(doc: DocFull) {
    this.id = doc.id;
    this.groupId = doc.groupId;
    this.version = doc.version;
    this.createdAt = doc.createdAt;
    this.updatedAt = doc.updatedAt;

    this.titleInput = el('input', { class: 'doc-title', value: doc.title, placeholder: '제목 없음', maxlength: 200 }) as HTMLInputElement;
    this.titleInput.oninput = () => {
      this.markDirty();
      this.renderBar();
    };
    this.titleInput.onkeydown = (ev) => {
      if (ev.isComposing) return;
      if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        this.editor.commands.focus('start');
      }
    };

    const mount = el('div', { class: 'editor' });
    this.editor = createEditor(mount, doc.content, {
      onChange: () => {
        this.markDirty();
        this.scheduleToc();
      },
      onSelection: () => this.renderTableTools(),
      upload: (f) => api.upload(f, this.id),
      onError: (m) => toast(m),
    });

    const article = el('article', { class: 'doc' }, this.titleInput, this.meta, mount);
    $main.replaceChildren(el('div', { class: 'doc-layout' }, article, this.toc));
    this.renderBar();
    this.renderMeta();
    this.renderToc();
    if (!doc.title) this.titleInput.focus();
  }

  renderBar() {
    const mn = group(this.groupId);
    const mj = mn?.parentId != null ? group(mn.parentId) : undefined;
    const listPath = mj && mn ? `/g/${mj.id}/${mn.id}` : '/';
    const back = el(
      'a',
      { class: 'back-btn', href: listPath, title: '문서 목록으로 (Alt+←)', onclick: (ev: MouseEvent) => (ev.preventDefault(), go(listPath)) },
      el('span', { class: 'back-arrow' }, '←'),
      `${mn?.name ?? ''} 목록`,
    );
    const crumbs = el(
      'div',
      { class: 'crumbs' },
      mj ? el('a', { href: `/g/${mj.id}`, onclick: (ev: MouseEvent) => (ev.preventDefault(), go(`/g/${mj.id}`)) }, mj.name) : null,
      el('span', { class: 'sep' }, '›'),
      mn && mj ? el('a', { href: listPath, onclick: (ev: MouseEvent) => (ev.preventDefault(), go(listPath)) }, mn.name) : null,
      el('span', { class: 'sep' }, '›'),
      el('span', { class: 'here' }, this.titleInput.value.trim() || '제목 없음'),
    );
    const tool = (label: string, title: string, fn: (b: HTMLElement) => void) => {
      const b = el('button', { type: 'button', class: 'tool', title }, label);
      b.onmousedown = (ev) => ev.preventDefault();
      b.onclick = () => fn(b);
      return b;
    };
    const tools = el(
      'div',
      { class: 'tools' },
      tool('▦ 표', '표 넣기 (3×3)', () => this.editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
      tool('▸ 접기', '접기 블록', () => this.editor.chain().focus().setDetails().updateAttributes('details', { open: true }).run()),
      tool('✅ 상태', '상태 이모지 (본문에서 : 입력)', (b) => openStatusPalette(this.editor, b)),
      tool('📎 첨부', '그림·파일 첨부 (끌어 놓기·붙여넣기도 됨)', () => pickAndInsertFiles(this.editor)),
      tool('― 구분선', '구분선', () => this.editor.chain().focus().setHorizontalRule().run()),
      this.tableTools,
    );
    $ctx.replaceChildren(el('div', { class: 'docbar' }, back, crumbs, this.status), tools);
    this.renderTableTools();
    this.renderStatus();
  }

  renderTableTools() {
    const e = this.editor;
    if (!e.isActive('table')) return this.tableTools.replaceChildren();
    const t = (label: string, title: string, fn: () => boolean, cls = '') => {
      const b = el('button', { type: 'button', class: `tool small ${cls}`, title }, label);
      b.onmousedown = (ev) => ev.preventDefault();
      b.onclick = () => fn();
      return b;
    };
    const c = () => e.chain().focus();
    this.tableTools.replaceChildren(
      el('span', { class: 'tools-sep' }),
      t('↑행', '위에 행 추가', () => c().addRowBefore().run()),
      t('↓행', '아래에 행 추가', () => c().addRowAfter().run()),
      t('←열', '왼쪽에 열 추가', () => c().addColumnBefore().run()),
      t('→열', '오른쪽에 열 추가', () => c().addColumnAfter().run()),
      t('행−', '행 삭제', () => c().deleteRow().run()),
      t('열−', '열 삭제', () => c().deleteColumn().run()),
      t('합치기', '칸 합치기·나누기', () => c().mergeOrSplit().run()),
      t('머리행', '머리글 행 켜기·끄기', () => c().toggleHeaderRow().run()),
      t('표 삭제', '표 삭제', () => c().deleteTable().run(), 'danger'),
    );
  }

  renderMeta() {
    this.meta.textContent = `작성 ${fmtTime(this.createdAt)} · 수정 ${fmtTime(this.updatedAt)}`;
  }

  renderStatus(text?: string) {
    if (this.conflict) {
      this.status.className = 'save-status conflict';
      this.status.replaceChildren(
        '다른 창에서 먼저 수정했습니다',
        el('button', { type: 'button', class: 'ghost', onclick: () => this.reloadFromServer() }, '새로 불러오기'),
        el('button', { type: 'button', class: 'ghost', onclick: () => this.overwrite() }, '내 글로 덮어쓰기'),
      );
      return;
    }
    this.status.className = 'save-status';
    this.status.textContent = text ?? (this.dirty || this.pending ? '수정됨' : '저장됨');
  }

  markDirty() {
    if (this.conflict || this.closed) return;
    this.dirty = true;
    this.renderStatus('수정됨');
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), SAVE_DELAY);
  }

  async save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving;
    if (!this.dirty && !this.pending) return;
    this.saving = this.doSave().finally(() => (this.saving = null));
    return this.saving;
  }

  private async doSave(): Promise<void> {
    while ((this.dirty || this.pending) && !this.conflict) {
      if (!this.pending) {
        this.pending = { requestId: crypto.randomUUID(), body: { baseVersion: this.version, title: this.titleInput.value, content: this.editor.getJSON() } };
        this.dirty = false;
      }
      this.renderStatus('저장 중…');
      try {
        const r = await api.saveDoc(this.id, { ...this.pending.body, requestId: this.pending.requestId });
        this.version = r.version;
        this.updatedAt = r.updatedAt;
        this.pending = null;
        this.renderMeta();
        this.renderStatus();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
          this.pending = null;
          this.conflict = true;
          this.renderStatus();
          return;
        }
        if (e instanceof ApiError && e.status < 500) {
          this.pending = null;
          this.dirty = true;
          this.renderStatus('저장 실패');
          toast(errText(e));
          return;
        }
        // 연결이 끊겼다: 같은 요청(같은 requestId)으로 다시 보낸다 → 두 번 반영되지 않는다
        this.renderStatus('연결 끊김 · 다시 시도 중');
        await new Promise((r) => setTimeout(r, 2000));
        if (this.closed && !this.pending) return;
      }
    }
  }

  async reloadFromServer() {
    const d = await api.doc(this.id);
    this.conflict = false;
    this.dirty = false;
    this.pending = null;
    this.version = d.version;
    this.updatedAt = d.updatedAt;
    this.titleInput.value = d.title;
    this.editor.commands.setContent(d.content, { emitUpdate: false });
    this.renderMeta();
    this.renderBar();
    this.renderToc();
  }

  async overwrite() {
    const d = await api.doc(this.id);
    this.version = d.version;
    this.conflict = false;
    this.dirty = true;
    await this.save();
  }

  /** 창을 닫을 때: 남은 변경을 keepalive로 보낸다 */
  unloadSave() {
    if (this.conflict || (!this.dirty && !this.pending)) return;
    const p = this.pending ?? { requestId: crypto.randomUUID(), body: { baseVersion: this.version, title: this.titleInput.value, content: this.editor.getJSON() } };
    void api.saveDoc(this.id, { ...p.body, requestId: p.requestId }, true).catch(() => {});
  }

  async close() {
    await this.save().catch(() => {});
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.tocTimer);
    this.editor.destroy();
  }

  scheduleToc() {
    clearTimeout(this.tocTimer);
    this.tocTimer = window.setTimeout(() => this.renderToc(), 400);
  }

  renderToc() {
    const heads: { level: number; text: string }[] = [];
    this.editor.state.doc.descendants((n) => {
      if (n.type.name === 'heading') heads.push({ level: n.attrs.level, text: n.textContent });
      return n.type.name !== 'heading';
    });
    if (heads.length < 2) return this.toc.replaceChildren();
    this.toc.replaceChildren(
      el('div', { class: 'toc-title' }, '목차'),
      ...heads.map((h, i) =>
        el(
          'button',
          {
            type: 'button',
            class: `toc-item lv${h.level}`,
            onclick: () => this.editor.view.dom.querySelectorAll('h1, h2, h3')[i]?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
          },
          h.text || '(빈 제목)',
        ),
      ),
    );
  }
}

// ---------- 전역 ----------

window.addEventListener('pagehide', () => session?.unloadSave());
window.addEventListener('keydown', (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
    ev.preventDefault();
    void session?.save();
  }
});
new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${$top.offsetHeight}px`)).observe($top);

(async () => {
  try {
    await reloadGroups();
  } catch (e) {
    $main.replaceChildren(el('div', { class: 'empty' }, '편집기 서버에 연결할 수 없습니다. npm run dev 로 켜 주세요.'));
    return;
  }
  void render();
})();
