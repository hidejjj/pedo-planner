/**
 * 편집기 JSON(ProseMirror) → 마크다운. AI가 읽는 내보내기용이라 되돌려 읽기(파싱)는 하지 않는다.
 * 취소선(~~ ~~)과 상태 이모지는 그대로 남긴다(읽기 규칙: ✅만 확정, 취소선은 철회).
 */
export interface PMNode {
  type: string;
  attrs?: Record<string, any>;
  content?: PMNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, any> }[];
}

/** 첨부 주소(/files/12/이름) → md에 적을 경로(디스크 절대 경로) */
export type LinkResolver = (href: string) => string;

export function toMarkdown(doc: PMNode, resolve: LinkResolver = (h) => h): string {
  const out = blocks(doc.content ?? [], resolve);
  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function blocks(nodes: PMNode[], r: LinkResolver): string {
  return nodes.map((n) => block(n, r)).filter((s) => s !== null).join('\n\n');
}

function prefixLines(s: string, first: string, rest: string): string {
  return s
    .split('\n')
    .map((ln, i) => (ln === '' && i > 0 ? '' : (i === 0 ? first : rest) + ln))
    .join('\n');
}

function block(n: PMNode, r: LinkResolver): string {
  switch (n.type) {
    case 'paragraph':
      return inline(n.content ?? [], r);
    case 'heading':
      return '#'.repeat(Math.min(6, Math.max(1, n.attrs?.level ?? 1))) + ' ' + inline(n.content ?? [], r);
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return list(n, r);
    case 'blockquote':
      return prefixLines(blocks(n.content ?? [], r), '> ', '> ');
    case 'codeBlock': {
      const lang = n.attrs?.language ?? '';
      const text = (n.content ?? []).map((t) => t.text ?? '').join('');
      return '```' + lang + '\n' + text + '\n```';
    }
    case 'horizontalRule':
      return '---';
    case 'image':
      return `![${n.attrs?.alt ?? ''}](${r(n.attrs?.src ?? '')})`;
    case 'table':
      return table(n, r);
    case 'details': {
      const summary = (n.content ?? []).find((c) => c.type === 'detailsSummary');
      const body = (n.content ?? []).find((c) => c.type === 'detailsContent');
      return `<details>\n<summary>${inline(summary?.content ?? [], r)}</summary>\n\n${blocks(body?.content ?? [], r)}\n\n</details>`;
    }
    default:
      return n.content ? blocks(n.content, r) : inline([n], r);
  }
}

function list(n: PMNode, r: LinkResolver): string {
  let num = n.attrs?.start ?? 1;
  return (n.content ?? [])
    .map((item) => {
      let marker = n.type === 'orderedList' ? `${num++}. ` : '- ';
      if (n.type === 'taskList') marker = item.attrs?.checked ? '- [x] ' : '- [ ] ';
      const pad = ' '.repeat(n.type === 'orderedList' ? marker.length : 2);
      const parts = (item.content ?? []).map((c) => block(c, r));
      return prefixLines(parts.join('\n'), marker, pad);
    })
    .join('\n');
}

function table(n: PMNode, r: LinkResolver): string {
  const rows = (n.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      (cell.content ?? [])
        .map((c) => block(c, r))
        .join('<br>')
        .replace(/\n/g, '<br>')
        .replace(/\|/g, '\\|'),
    ),
  );
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((x) => x.length));
  const line = (cells: string[]) => '| ' + Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ') + ' |';
  const head = line(rows[0]!);
  const sep = '| ' + Array.from({ length: width }, () => '---').join(' | ') + ' |';
  return [head, sep, ...rows.slice(1).map(line)].join('\n');
}

const WRAP: Record<string, (s: string, attrs?: Record<string, any>) => string> = {
  code: (s) => '`' + s + '`',
  bold: (s) => `**${s}**`,
  italic: (s) => `*${s}*`,
  strike: (s) => `~~${s}~~`,
  underline: (s) => `<u>${s}</u>`,
  highlight: (s) => `<mark>${s}</mark>`,
};
const ORDER = ['code', 'underline', 'highlight', 'strike', 'italic', 'bold', 'link'];

function inline(nodes: PMNode[], r: LinkResolver): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '\n';
      if (n.type === 'image') return `![${n.attrs?.alt ?? ''}](${r(n.attrs?.src ?? '')})`;
      if (n.type !== 'text') return n.content ? inline(n.content, r) : '';
      let text = n.text ?? '';
      const marks = [...(n.marks ?? [])].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));
      // 앞뒤 공백은 표시 기호 밖으로 뺀다("** 글**"은 굵게가 안 된다)
      const lead = text.match(/^\s*/)![0];
      const trail = text.slice(lead.length).match(/\s*$/)![0];
      let core = text.slice(lead.length, text.length - trail.length);
      if (!core) return text;
      for (const m of marks) {
        if (m.type === 'link') core = `[${core}](${r(m.attrs?.href ?? '')})`;
        else if (WRAP[m.type]) core = WRAP[m.type]!(core, m.attrs);
      }
      return lead + core + trail;
    })
    .join('');
}

/** 화면에 보이는 글만(검색용) */
export function toPlainText(doc: PMNode): string {
  const parts: string[] = [];
  const walk = (n: PMNode) => {
    if (n.text) parts.push(n.text);
    n.content?.forEach(walk);
  };
  walk(doc);
  return parts.join(' ');
}
