import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toMarkdown } from './markdown.ts';

const p = (...content: any[]) => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]) => ({ type: 'text', text, marks: marks.map((type) => ({ type })) });
const li = (...content: any[]) => ({ type: 'listItem', content });

test('제목·취소선·상태 이모지를 그대로 남긴다', () => {
  const md = toMarkdown({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [t('전투')] },
      p(t('✅ 확정 '), t('병종 상성 없앤다', 'strike')),
      p(t(' 굵게 ', 'bold'), t('끝')),
    ],
  });
  assert.equal(md, '## 전투\n\n✅ 확정 ~~병종 상성 없앤다~~\n\n **굵게** 끝\n');
});

test('글머리·번호 목록과 들여쓰기', () => {
  const md = toMarkdown({
    type: 'doc',
    content: [
      { type: 'bulletList', content: [li(p(t('가')), { type: 'bulletList', content: [li(p(t('나')))] }), li(p(t('다')))] },
      { type: 'orderedList', attrs: { start: 1 }, content: [li(p(t('하나'))), li(p(t('둘')), { type: 'orderedList', attrs: { start: 1 }, content: [li(p(t('셋')))] })] },
    ],
  });
  assert.equal(md, '- 가\n  - 나\n- 다\n\n1. 하나\n2. 둘\n   1. 셋\n');
});

test('표: 칸 안 | 는 이스케이프', () => {
  const cell = (type: string, s: string) => ({ type, content: [p(t(s))] });
  const md = toMarkdown({
    type: 'doc',
    content: [
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', '층'), cell('tableHeader', '항목')] },
          { type: 'tableRow', content: [cell('tableCell', '화폐'), cell('tableCell', '주화|도토리')] },
        ],
      },
    ],
  });
  assert.equal(md, '| 층 | 항목 |\n| --- | --- |\n| 화폐 | 주화\\|도토리 |\n');
});

test('접기 블록과 첨부 경로 바꾸기', () => {
  const md = toMarkdown(
    {
      type: 'doc',
      content: [
        { type: 'details', content: [{ type: 'detailsSummary', content: [t('내용보기')] }, { type: 'detailsContent', content: [p(t('안'))] }] },
        { type: 'image', attrs: { src: '/files/3/a.png', alt: 'a.png' } },
      ],
    },
    (h) => h.replace('/files/3/a.png', '/abs/a.png'),
  );
  assert.equal(md, '<details>\n<summary>내용보기</summary>\n\n안\n\n</details>\n\n![a.png](/abs/a.png)\n');
});
