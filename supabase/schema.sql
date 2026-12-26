-- BullsNote Stage 2: Supabase Cloud Sync Schema & RLS Policies
-- Supabase Dashboard > SQL Editor 에서 전체 스크립트를 실행하세요.

-- 1. 프로젝트(폴더) 테이블
create table if not exists public.bullsnote_projects (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);

-- 2. 노트 테이블
create table if not exists public.bullsnote_notes (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);

-- 3. 사용자 설정 테이블 (할일 상태 라벨 등)
create table if not exists public.bullsnote_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at bigint not null,
  deleted boolean not null default false
);

-- 4. 조회 성능 향상을 위한 인덱스
create index if not exists idx_bullsnote_projects_user_updated
  on public.bullsnote_projects (user_id, updated_at desc);

create index if not exists idx_bullsnote_notes_user_updated
  on public.bullsnote_notes (user_id, updated_at desc);

create index if not exists idx_bullsnote_settings_user_updated
  on public.bullsnote_settings (user_id, updated_at desc);

-- 5. 권한 부여 (authenticated 역할이 RLS 정책 하에 테이블에 접근할 수 있도록 명시)
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.bullsnote_projects to authenticated;
grant select, insert, update, delete on table public.bullsnote_notes to authenticated;
grant select, insert, update, delete on table public.bullsnote_settings to authenticated;

-- 6. Row Level Security (RLS) 활성화
alter table public.bullsnote_projects enable row level security;
alter table public.bullsnote_notes enable row level security;
alter table public.bullsnote_settings enable row level security;

-- 7. 본인 데이터만 읽기/쓰기/수정/삭제 가능하도록 정책 생성
drop policy if exists "bullsnote_projects_owner_all" on public.bullsnote_projects;
create policy "bullsnote_projects_owner_all"
  on public.bullsnote_projects
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "bullsnote_notes_owner_all" on public.bullsnote_notes;
create policy "bullsnote_notes_owner_all"
  on public.bullsnote_notes
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "bullsnote_settings_owner_all" on public.bullsnote_settings;
create policy "bullsnote_settings_owner_all"
  on public.bullsnote_settings
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 8. 노트 이력(스냅샷) 테이블: 노트 본문 행에서 분리해 동기화 전송량(egress)을 줄인다
--    스냅샷 1개 = 1행, 저장 후 변경하지 않는다(insert-only).
--    server_at은 서버가 매기는 시각(ms)이라 기기 시계와 무관하게 증분 조회 커서로 쓴다.
create table if not exists public.bullsnote_note_history (
  user_id uuid not null references auth.users(id) on delete cascade,
  note_id text not null,
  saved_at bigint not null,
  snapshot jsonb not null,
  server_at bigint not null default (floor(extract(epoch from clock_timestamp()) * 1000))::bigint,
  primary key (user_id, note_id, saved_at)
);

create index if not exists idx_bullsnote_note_history_user_server
  on public.bullsnote_note_history (user_id, server_at);

grant select, insert, delete on table public.bullsnote_note_history to authenticated;  -- insert-only (UPDATE 없음)
alter table public.bullsnote_note_history enable row level security;

drop policy if exists "bullsnote_note_history_owner_all" on public.bullsnote_note_history;
create policy "bullsnote_note_history_owner_all"
  on public.bullsnote_note_history
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 노트당 최신 30개(앱의 MAX_HISTORY)만 유지
create or replace function public.bullsnote_prune_note_history()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  delete from public.bullsnote_note_history h
  where h.user_id = new.user_id
    and h.note_id = new.note_id
    and h.saved_at < (
      select k.saved_at from public.bullsnote_note_history k
      where k.user_id = new.user_id and k.note_id = new.note_id
      order by k.saved_at desc
      offset 29 limit 1
    );
  return null;
end;
$$;

drop trigger if exists trg_bullsnote_prune_note_history on public.bullsnote_note_history;
create trigger trg_bullsnote_prune_note_history
  after insert on public.bullsnote_note_history
  for each row execute function public.bullsnote_prune_note_history();

-- 노트가 삭제(툼스톤)되면 그 노트의 이력도 정리
create or replace function public.bullsnote_cleanup_note_history()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  delete from public.bullsnote_note_history h
  where h.user_id = new.user_id and h.note_id = new.id;
  return null;
end;
$$;

drop trigger if exists trg_bullsnote_cleanup_note_history on public.bullsnote_notes;
create trigger trg_bullsnote_cleanup_note_history
  after insert or update of deleted on public.bullsnote_notes
  for each row when (new.deleted) execute function public.bullsnote_cleanup_note_history();

-- 9. 서버 시각 증분 커서 (기존 프로젝트는 supabase/migrate_server_cursor.sql 실행)
--    server_updated_at은 삽입·갱신 때마다 서버가 매기는 시각(ms)이며, 앱의 증분 pull 커서로 쓴다.
alter table public.bullsnote_notes
  add column if not exists server_updated_at bigint not null
  default (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;
alter table public.bullsnote_projects
  add column if not exists server_updated_at bigint not null
  default (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;

create or replace function public.bullsnote_touch_server_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.server_updated_at := (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;
  return new;
end;
$$;

drop trigger if exists trg_bullsnote_notes_server_updated_at on public.bullsnote_notes;
create trigger trg_bullsnote_notes_server_updated_at
  before insert or update on public.bullsnote_notes
  for each row execute function public.bullsnote_touch_server_updated_at();

drop trigger if exists trg_bullsnote_projects_server_updated_at on public.bullsnote_projects;
create trigger trg_bullsnote_projects_server_updated_at
  before insert or update on public.bullsnote_projects
  for each row execute function public.bullsnote_touch_server_updated_at();

create index if not exists idx_bullsnote_notes_user_server
  on public.bullsnote_notes (user_id, server_updated_at, id);
create index if not exists idx_bullsnote_projects_user_server
  on public.bullsnote_projects (user_id, server_updated_at, id);

create or replace function public.bullsnote_touch_history_server_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.server_at := (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;
  return new;
end;
$$;

drop trigger if exists trg_bullsnote_note_history_server_at on public.bullsnote_note_history;
create trigger trg_bullsnote_note_history_server_at
  before insert on public.bullsnote_note_history
  for each row execute function public.bullsnote_touch_history_server_at();

revoke update on table public.bullsnote_note_history from authenticated;
