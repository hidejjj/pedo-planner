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
  content: any;
  version: number;
}
export interface Attachment {
  id: number;
  url: string;
  name: string;
  mime: string;
  size: number;
}
export interface Trash {
  groups: { id: number; parentId: number | null; name: string; parentName: string | null; deletedAt: string }[];
  docs: { id: number; title: string; groupName: string; parentName: string | null; deletedAt: string }[];
}

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

async function req<T>(method: string, url: string, body?: unknown, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...init,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new ApiError(res.status, j.error ?? `HTTP_${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  groups: () => req<{ groups: Group[] }>('GET', '/api/groups').then((r) => r.groups),
  createGroup: (parentId: number | null, name: string) => req<{ id: number }>('POST', '/api/groups', { parentId, name }),
  renameGroup: (id: number, name: string) => req('PATCH', `/api/groups/${id}`, { name }),
  reorderGroups: (parentId: number | null, ids: number[]) => req('POST', '/api/groups/reorder', { parentId, ids }),
  deleteGroup: (id: number) => req('DELETE', `/api/groups/${id}`),

  docs: (groupId: number) => req<{ docs: DocSummary[] }>('GET', `/api/groups/${groupId}/docs`).then((r) => r.docs),
  createDoc: (groupId: number, title = '') => req<{ id: number }>('POST', `/api/groups/${groupId}/docs`, { title }),
  reorderDocs: (groupId: number, ids: number[]) => req('POST', '/api/docs/reorder', { groupId, ids }),
  doc: (id: number) => req<DocFull>('GET', `/api/docs/${id}`),
  saveDoc: (id: number, body: { baseVersion: number; requestId: string; title: string; content: unknown }, keepalive = false) =>
    req<{ version: number; updatedAt: string }>('PUT', `/api/docs/${id}`, body, keepalive ? { keepalive: true } : undefined),
  moveDoc: (id: number, groupId: number) => req('POST', `/api/docs/${id}/move`, { groupId }),
  deleteDoc: (id: number) => req('DELETE', `/api/docs/${id}`),

  trash: () => req<Trash>('GET', '/api/trash'),
  restoreGroup: (id: number) => req('POST', `/api/trash/groups/${id}/restore`),
  restoreDoc: (id: number) => req('POST', `/api/trash/docs/${id}/restore`),

  upload: async (file: File, docId: number): Promise<Attachment> => {
    const res = await fetch(`/api/attachments?docId=${docId}`, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
      body: file,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new ApiError(res.status, j.error ?? `HTTP_${res.status}`);
    }
    return res.json();
  },
};

export const ERROR_TEXT: Record<string, string> = {
  NAME_REQUIRED: '이름을 입력하세요.',
  NAME_TOO_LONG: '이름은 60자까지입니다.',
  TOO_LARGE: '파일이 너무 큽니다.',
  VERSION_CONFLICT: '다른 창에서 먼저 수정했습니다.',
};
export const errText = (e: unknown) => (e instanceof ApiError ? (ERROR_TEXT[e.code] ?? `오류: ${e.code}`) : '서버에 연결할 수 없습니다.');
