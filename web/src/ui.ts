type Attrs = Record<string, any>;

/** 작은 DOM 도우미: el('div', {class:'x', onclick}, 자식...) */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined | false)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') (node as any)[k] = v;
    else if (k === 'class') node.className = v;
    else if (k === 'style') node.setAttribute('style', v);
    else if (k in node && typeof v !== 'string') (node as any)[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

const fmtCache = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** 2026-12-15 10:21 */
export function fmtTime(iso: string): string {
  const p = Object.fromEntries(fmtCache.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

let toastTimer: number | undefined;
export function toast(msg: string) {
  let t = document.querySelector<HTMLElement>('.toast');
  if (!t) {
    t = el('div', { class: 'toast' });
    document.body.append(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t!.classList.remove('show'), 2600);
}

/** 떠 있는 작은 메뉴(⋯ 버튼) */
export function popupMenu(anchor: HTMLElement, items: [string, () => void, string?][]) {
  document.querySelector('.menu')?.remove();
  const r = anchor.getBoundingClientRect();
  const m = el(
    'div',
    { class: 'menu' },
    ...items.map(([label, fn, cls]) =>
      el(
        'button',
        {
          type: 'button',
          class: `menu-item ${cls ?? ''}`,
          onclick: () => {
            m.remove();
            fn();
          },
        },
        label,
      ),
    ),
  );
  document.body.append(m);
  m.style.top = `${r.bottom + 4}px`;
  m.style.left = `${Math.min(r.left, window.innerWidth - m.offsetWidth - 8)}px`;
  const close = (ev: Event) => {
    if (!m.contains(ev.target as Node)) {
      m.remove();
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', esc, true);
    }
  };
  const esc = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') close(ev);
  };
  setTimeout(() => {
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', esc, true);
  });
}

/** 자리에서 바로 이름 입력(Enter 저장, Esc·바깥 클릭 취소) */
export function inlineInput(host: HTMLElement, initial: string, onSubmit: (v: string) => Promise<void> | void, placeholder = '') {
  const input = el('input', { class: 'inline-input', value: initial, placeholder, maxlength: 60 }) as HTMLInputElement;
  const prev = Array.from(host.childNodes);
  host.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const restore = () => {
    if (done) return;
    done = true;
    host.replaceChildren(...prev);
  };
  input.onkeydown = async (ev) => {
    if (ev.isComposing) return; // 한글 조합 중 Enter는 무시
    if (ev.key === 'Escape') restore();
    if (ev.key === 'Enter') {
      const v = input.value.trim();
      if (!v) return restore();
      done = true;
      await onSubmit(v);
    }
  };
  input.onblur = () => setTimeout(restore, 100);
}

/** 끌어서 순서 바꾸기. 놓으면 새 id 순서를 넘긴다 */
export function sortable(container: HTMLElement, itemSelector: string, onDrop: (ids: number[]) => void, axis: 'x' | 'y' = 'x') {
  let dragging: HTMLElement | null = null;
  container.addEventListener('dragstart', (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>(itemSelector);
    if (!t) return;
    dragging = t;
    t.classList.add('dragging');
    ev.dataTransfer!.effectAllowed = 'move';
    ev.dataTransfer!.setData('text/plain', t.dataset.id ?? '');
  });
  container.addEventListener('dragover', (ev) => {
    if (!dragging) return;
    ev.preventDefault();
    const over = (ev.target as HTMLElement).closest<HTMLElement>(itemSelector);
    if (!over || over === dragging || over.parentElement !== dragging.parentElement) return;
    const r = over.getBoundingClientRect();
    const after = axis === 'x' ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2;
    over.parentElement!.insertBefore(dragging, after ? over.nextSibling : over);
  });
  container.addEventListener('dragend', () => {
    if (!dragging) return;
    dragging.classList.remove('dragging');
    const ids = Array.from(dragging.parentElement!.querySelectorAll<HTMLElement>(`:scope > ${itemSelector}`)).map((x) => Number(x.dataset.id));
    dragging = null;
    onDrop(ids);
  });
}
