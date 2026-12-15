-- 대그룹·중그룹(parent_id가 비면 대그룹). 삭제는 휴지통(deleted_at)
create table groups (
  id serial primary key,
  parent_id int references groups(id),
  name text not null,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index groups_parent on groups(parent_id, sort_order);

-- 문서(중그룹 안에 여러 장). content = 편집기 JSON, content_md = 내보내기·검색용
create table documents (
  id serial primary key,
  group_id int not null references groups(id),
  title text not null default '',
  content jsonb not null default '{"type":"doc","content":[]}',
  content_md text not null default '',
  version int not null default 1,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index documents_group on documents(group_id, sort_order);

-- 이전 판(자동 저장 중 일정 간격마다 한 장)
create table document_revisions (
  id serial primary key,
  document_id int not null references documents(id),
  version int not null,
  title text not null,
  content jsonb not null,
  created_at timestamptz not null default now()
);
create index document_revisions_doc on document_revisions(document_id, created_at desc);

-- 저장 요청 기록: 같은 요청을 다시 보내도 한 번만 반영한다
create table save_requests (
  request_id text primary key,
  document_id int not null references documents(id),
  version int not null,
  updated_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- 첨부 파일(같은 내용은 하나만 저장)
create table attachments (
  id serial primary key,
  document_id int references documents(id),
  original_name text not null,
  stored_path text not null,
  mime text not null,
  size int not null,
  sha256 text not null unique,
  created_at timestamptz not null default now()
);
