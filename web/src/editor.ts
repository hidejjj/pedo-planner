import { Editor, Extension, type Range } from '@tiptap/core';
import BubbleMenu from '@tiptap/extension-bubble-menu';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import { el } from './ui.ts';

/** 상태 이모지(쓸데없이 넓은 목록은 두지 않는다). 읽기 규칙: ✅만 확정 */
export const STATUS = [
  { e: '✅', name: '완료·확정', keys: ['완료', '확정', 'ok', 'done', 'v'] },
  { e: '🚫', name: '취소·금지', keys: ['취소', '금지', '철회', 'no', 'x'] },
  { e: '🔄', name: '진행중', keys: ['진행', 'ing'] },
  { e: '⏳', name: '대기·보류', keys: ['대기', '보류', 'wait'] },
  { e: '❓', name: '미정', keys: ['미정', '?'] },
  { e: '⚠️', name: '확인 필요', keys: ['확인', '주의', '!'] },
  { e: '📌', name: '결정 필요', keys: ['결정', '중요', 'pin'] },
] as const;
type Status = (typeof STATUS)[number];

const TEXT_COLORS = [
  ['기본', ''],
  ['회색', '#8a8a86'],
  ['빨강', '#d44c47'],
  ['주황', '#d9730d'],
  ['초록', '#448361'],
  ['파랑', '#337ea9'],
  ['보라', '#9065b0'],
] as const;
const BG_COLORS = [
  ['없음', ''],
  ['회색', '#ececea'],
  ['빨강', '#fbe4e4'],
  ['주황', '#fbecdd'],
  ['노랑', '#fbf3db'],
  ['초록', '#ddedea'],
  ['파랑', '#ddebf1'],
  ['보라', '#eae4f2'],
] as const;

// ---------- '-' + 탭 → 글머리 기호, 목록 밖 탭은 편집기 안에 머문다 ----------

const ListByTab = Extension.create({
  name: 'listByTab',
  priority: 50, // 표·목록의 탭 처리가 먼저 돈다
  addKeyboardShortcuts() {
    const inList = () => {
      const { $from } = this.editor.state.selection;
      for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'listItem') return true;
      return false;
    };
    return {
      Tab: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const p = $from.parent;
        if (empty && p.type.name === 'paragraph' && !inList() && $from.parentOffset === p.content.size) {
          const t = p.textContent;
          const range = { from: $from.start(), to: $from.end() };
          if (t === '-' || t === '*' || t === '•') return editor.chain().deleteRange(range).toggleBulletList().run();
          const m = /^(\d+)[.)]$/.exec(t);
          if (m) {
            return editor
              .chain()
              .deleteRange(range)
              .toggleOrderedList()
              .updateAttributes('orderedList', { start: Number(m[1]) })
              .run();
          }
        }
        return true;
      },
      'Shift-Tab': () => true,
    };
  },
});

// ---------- ':' 입력 → 상태 이모지 고르기 ----------

class Palette {
  root = el('div', { class: 'palette', role: 'listbox' });
  items: Status[] = [];
  index = 0;
  onPick: (s: Status) => void = () => {};
  constructor() {
    document.body.append(this.root);
    this.hide();
  }
  show(items: Status[], rect: DOMRect | null, onPick: (s: Status) => void) {
    this.items = items;
    this.onPick = onPick;
    this.index = 0;
    this.render();
    if (!items.length || !rect) return this.hide();
    this.root.style.display = 'block';
    const h = this.root.offsetHeight;
    const below = rect.bottom + 6 + h < window.innerHeight;
    this.root.style.left = `${Math.min(rect.left, window.innerWidth - this.root.offsetWidth - 8)}px`;
    this.root.style.top = `${below ? rect.bottom + 6 : rect.top - h - 6}px`;
  }
  render() {
    this.root.replaceChildren(
      ...this.items.map((s, i) =>
        el(
          'button',
          {
            class: 'pal-item' + (i === this.index ? ' on' : ''),
            type: 'button',
            onmousedown: (ev: MouseEvent) => {
              ev.preventDefault();
              this.onPick(s);
            },
          },
          el('span', { class: 'pal-key' }, String(STATUS.indexOf(s) + 1)),
          el('span', { class: 'pal-emoji' }, s.e),
          el('span', { class: 'pal-name' }, s.name),
        ),
      ),
    );
  }
  move(d: number) {
    if (!this.items.length) return;
    this.index = (this.index + d + this.items.length) % this.items.length;
    this.render();
  }
  hide() {
    this.root.style.display = 'none';
    this.items = [];
  }
  get open() {
    return this.root.style.display !== 'none' && this.items.length > 0;
  }
}

const palette = new Palette();

const StatusEmoji = Extension.create({
  name: 'statusEmoji',
  addProseMirrorPlugins() {
    return [
      Suggestion<Status, Status>({
        editor: this.editor,
        pluginKey: new PluginKey('statusEmoji'),
        char: ':',
        allowSpaces: false,
        items: ({ query }) => {
          const q = query.toLowerCase();
          if (!q) return [...STATUS];
          return STATUS.filter((s) => s.name.includes(q) || s.keys.some((k) => k.startsWith(q)));
        },
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, `${props.e} `).run();
        },
        render: () => {
          let current: SuggestionProps<Status, Status> | null = null;
          const pick = (s: Status) => current?.command(s);
          return {
            onStart: (p) => {
              current = p;
              palette.show(p.items, p.clientRect?.() ?? null, pick);
            },
            onUpdate: (p) => {
              current = p;
              palette.show(p.items, p.clientRect?.() ?? null, pick);
            },
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              if (!palette.open) return false;
              if (event.key === 'Escape') {
                palette.hide();
                return true;
              }
              if (event.key === 'ArrowDown') return palette.move(1), true;
              if (event.key === 'ArrowUp') return palette.move(-1), true;
              if (event.key === 'Enter' || event.key === 'Tab') {
                const s = palette.items[palette.index];
                if (s) pick(s);
                return true;
              }
              if (current && current.query === '' && /^[1-7]$/.test(event.key)) {
                pick(STATUS[Number(event.key) - 1]!);
                return true;
              }
              return false;
            },
            onExit: () => {
              current = null;
              palette.hide();
            },
          };
        },
      }),
    ];
  },
});

/** 상태 버튼에서 연다(현재 커서 자리에 넣는다) */
export function openStatusPalette(editor: Editor, anchor: HTMLElement) {
  palette.show([...STATUS], anchor.getBoundingClientRect(), (s) => {
    palette.hide();
    editor.chain().focus().insertContent(`${s.e} `).run();
  });
  const close = (ev: MouseEvent) => {
    if (!palette.root.contains(ev.target as Node)) {
      palette.hide();
      document.removeEventListener('mousedown', close, true);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', close, true));
}

// ---------- 드래그 서식 메뉴(댓글·수학·AI 다듬기는 넣지 않는다) ----------

function buildBubble(getEditor: () => Editor): HTMLElement {
  const menu = el('div', { class: 'bubble' });
  const pop = el('div', { class: 'bubble-pop' });
  const ed = () => getEditor();
  const keep = (ev: Event) => ev.preventDefault();

  const btn = (label: string | Node, title: string, run: () => void, active?: () => boolean, cls = '') => {
    const b = el('button', { type: 'button', class: `bb ${cls}`, title, onmousedown: keep, onclick: run }, label);
    if (active) (b as any)._active = active;
    return b;
  };

  const blockLabel = () => {
    const e = ed();
    for (const l of [1, 2, 3] as const) if (e.isActive('heading', { level: l })) return `제목${l}`;
    if (e.isActive('bulletList')) return '글머리';
    if (e.isActive('orderedList')) return '번호';
    return '본문';
  };
  const blockBtn = el('button', { type: 'button', class: 'bb bb-block', onmousedown: keep }, '본문 ▾');
  blockBtn.onclick = () =>
    togglePop(blockBtn, [
      ['본문', () => ed().chain().focus().setParagraph().run()],
      ['제목1', () => ed().chain().focus().toggleHeading({ level: 1 }).run()],
      ['제목2', () => ed().chain().focus().toggleHeading({ level: 2 }).run()],
      ['제목3', () => ed().chain().focus().toggleHeading({ level: 3 }).run()],
      ['글머리 목록', () => ed().chain().focus().toggleBulletList().run()],
      ['번호 목록', () => ed().chain().focus().toggleOrderedList().run()],
      ['인용', () => ed().chain().focus().toggleBlockquote().run()],
    ]);

  const colorBtn = el('button', { type: 'button', class: 'bb bb-color', title: '글자색·배경색', onmousedown: keep }, 'A');
  colorBtn.onclick = () => {
    if (pop.dataset.for === 'color') return closePop();
    pop.dataset.for = 'color';
    pop.replaceChildren(
      el('div', { class: 'pop-title' }, '글자색'),
      el(
        'div',
        { class: 'swatches' },
        ...TEXT_COLORS.map(([n, c]) =>
          el(
            'button',
            {
              type: 'button',
              class: 'sw',
              title: n,
              style: `color:${c || 'inherit'}`,
              onmousedown: keep,
              onclick: () => {
                c ? ed().chain().focus().setColor(c).run() : ed().chain().focus().unsetColor().run();
                closePop();
              },
            },
            'A',
          ),
        ),
      ),
      el('div', { class: 'pop-title' }, '배경색'),
      el(
        'div',
        { class: 'swatches' },
        ...BG_COLORS.map(([n, c]) =>
          el('button', {
            type: 'button',
            class: 'sw sw-bg' + (c ? '' : ' sw-none'),
            title: n,
            style: c ? `background:${c}` : '',
            onmousedown: keep,
            onclick: () => {
              c ? ed().chain().focus().setHighlight({ color: c }).run() : ed().chain().focus().unsetHighlight().run();
              closePop();
            },
          }),
        ),
      ),
    );
    placePop(colorBtn);
  };

  function togglePop(anchor: HTMLElement, items: [string, () => void][]) {
    if (pop.dataset.for === 'block') return closePop();
    pop.dataset.for = 'block';
    pop.replaceChildren(
      ...items.map(([n, f]) =>
        el(
          'button',
          {
            type: 'button',
            class: 'pop-item' + (n.startsWith(blockLabel()) ? ' on' : ''),
            onmousedown: keep,
            onclick: () => {
              f();
              closePop();
            },
          },
          n,
        ),
      ),
    );
    placePop(anchor);
  }
  function placePop(anchor: HTMLElement) {
    pop.style.display = 'block';
    pop.style.left = `${anchor.offsetLeft}px`;
  }
  function closePop() {
    pop.style.display = 'none';
    delete pop.dataset.for;
  }

  const link = () => {
    const e = ed();
    if (e.isActive('link')) return e.chain().focus().extendMarkRange('link').unsetLink().run();
    const url = window.prompt('링크 주소');
    if (!url) return;
    const href = /^(https?:|mailto:|\/)/.test(url) ? url : `https://${url}`;
    e.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  const buttons = [
    blockBtn,
    colorBtn,
    el('span', { class: 'bb-sep' }),
    btn(el('b', {}, 'B'), '굵게 (⌘B)', () => ed().chain().focus().toggleBold().run(), () => ed().isActive('bold')),
    btn(el('i', {}, 'I'), '기울임 (⌘I)', () => ed().chain().focus().toggleItalic().run(), () => ed().isActive('italic')),
    btn(el('u', {}, 'U'), '밑줄 (⌘U)', () => ed().chain().focus().toggleUnderline().run(), () => ed().isActive('underline')),
    btn(el('s', {}, 'S'), '취소선 (⌘⇧S)', () => ed().chain().focus().toggleStrike().run(), () => ed().isActive('strike')),
    btn('🔗', '링크', link, () => ed().isActive('link')),
    btn('</>', '코드', () => ed().chain().focus().toggleCode().run(), () => ed().isActive('code'), 'bb-code'),
    el('span', { class: 'bb-sep' }),
    btn('T̸', '서식 지우기', () => ed().chain().focus().unsetAllMarks().run()),
  ];
  menu.append(...buttons, pop);
  closePop();

  (menu as any)._refresh = () => {
    blockBtn.textContent = `${blockLabel()} ▾`;
    for (const b of buttons) {
      const a = (b as any)._active as (() => boolean) | undefined;
      if (a) b.classList.toggle('on', a());
    }
  };
  (menu as any)._close = closePop;
  return menu;
}

// ---------- 편집기 만들기 ----------

export interface EditorHooks {
  onChange: () => void;
  onSelection: () => void;
  upload: (file: File) => Promise<{ url: string; name: string; mime: string }>;
  onError: (msg: string) => void;
}

export function createEditor(mount: HTMLElement, content: unknown, hooks: EditorHooks): Editor {
  let editor!: Editor;
  const bubble = buildBubble(() => editor);

  const insertFiles = async (files: File[], pos?: number) => {
    for (const f of files) {
      try {
        const a = await hooks.upload(f);
        const node = a.mime.startsWith('image/')
          ? { type: 'image', attrs: { src: a.url, alt: a.name } }
          : { type: 'paragraph', content: [{ type: 'text', text: `📎 ${a.name}`, marks: [{ type: 'link', attrs: { href: a.url } }] }] };
        const chain = editor.chain().focus();
        (pos === undefined ? chain.insertContent(node) : chain.insertContentAt(pos, node)).run();
      } catch (e) {
        hooks.onError(`첨부 실패: ${f.name}`);
      }
    }
  };

  editor = new Editor({
    element: mount,
    content: content as any,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Image.configure({ inline: false, allowBase64: false }),
      TableKit.configure({ table: { resizable: true } }),
      Details.configure({ persist: true, HTMLAttributes: { class: 'details' } }),
      DetailsSummary,
      DetailsContent,
      Placeholder.configure({
        placeholder: ({ node }) => (node.type.name === 'detailsSummary' ? '접기 제목' : node.type.name === 'heading' ? '제목' : ''),
      }),
      ListByTab,
      StatusEmoji,
      BubbleMenu.configure({
        element: bubble,
        options: { placement: 'top', offset: 8 },
        shouldShow: ({ editor: e, from, to }) => from !== to && !e.isActive('image') && e.isEditable,
      }),
    ],
    editorProps: {
      attributes: { class: 'prose', spellcheck: 'false' },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return false;
        void insertFiles(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
        if (moved || !files.length) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertFiles(files, pos);
        return true;
      },
      handleClick: (_view, _pos, event) => {
        // 링크는 ⌘/Ctrl+클릭으로 연다(그냥 클릭은 글 고치기)
        const a = (event.target as HTMLElement).closest('a');
        if (a && (event.metaKey || event.ctrlKey)) {
          window.open(a.getAttribute('href') ?? '', '_blank', 'noopener');
          return true;
        }
        return false;
      },
    },
    onUpdate: () => hooks.onChange(),
    onSelectionUpdate: () => {
      (bubble as any)._refresh();
      hooks.onSelection();
    },
    onTransaction: () => (bubble as any)._refresh(),
    onBlur: () => (bubble as any)._close(),
  });
  (editor as any).__insertFiles = insertFiles;
  return editor;
}

export function pickAndInsertFiles(editor: Editor) {
  const input = el('input', { type: 'file', multiple: true }) as HTMLInputElement;
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    if (files.length) void (editor as any).__insertFiles(files);
  };
  input.click();
}

export type { Range };
