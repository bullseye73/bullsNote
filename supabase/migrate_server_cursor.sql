-- BullsNote: 증분 동기화를 서버 시각 커서로 전환하는 마이그레이션 (1회, 여러 번 실행해도 안전)
--
-- 왜: 증분 pull 커서가 기기 시계(updated_at) 기준이면, 오프라인에서 한 편집이나 시계가 틀린 기기의
--     변경을 다른 기기가 최대 24시간 놓친다. 서버가 매기는 시각(server_updated_at)을 커서로 쓰면 이 문제가 없다.
--
-- 호환성:
--   - 기존 앱(v2.0.18 이하)은 이 컬럼을 모르지만 select·upsert가 컬럼을 명시하므로 영향이 없다.
--     값은 트리거가 채운다.
--   - 새 앱은 이 컬럼이 없으면 기기 시각 커서로 자동 전환되므로, 앱 배포와 이 마이그레이션의 순서는 자유롭다.
--
-- 순서: 노트 행에 이력이 다시 들어갔다면 supabase/migrate_note_history.sql 을 먼저 실행하세요.
--       (그 UPDATE가 서버 시각을 갱신하면 모든 기기가 노트를 한 번 더 내려받습니다.)

begin;

-- 1) 서버 시각 컬럼: 기존 행은 마이그레이션 시각으로 채운다.
--    기기 시각(updated_at)으로 채우면, 시계가 앞선 기기의 값이 커서를 미래로 밀어 이후 변경을 놓칠 수 있다.
alter table public.bullsnote_notes
  add column if not exists server_updated_at bigint not null
  default (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;
alter table public.bullsnote_projects
  add column if not exists server_updated_at bigint not null
  default (floor(extract(epoch from clock_timestamp()) * 1000))::bigint;

-- 2) 삽입·갱신 때마다 서버가 시각을 매긴다 (클라이언트가 보낸 값은 무시)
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

-- 3) 증분 조회·keyset 페이지용 인덱스
create index if not exists idx_bullsnote_notes_user_server
  on public.bullsnote_notes (user_id, server_updated_at, id);
create index if not exists idx_bullsnote_projects_user_server
  on public.bullsnote_projects (user_id, server_updated_at, id);

-- 4) 이력 테이블 보강 (교차 검토 지적)
--    - server_at도 클라이언트 값 대신 서버가 강제로 매긴다
--    - insert-only이므로 UPDATE 권한은 회수한다 (DELETE는 정리 트리거가 호출자 권한으로 쓰므로 유지)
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

-- PostgREST가 새 컬럼을 바로 알도록 스키마 캐시 갱신
notify pgrst, 'reload schema';

commit;

-- 되돌리기 (필요할 때만):
-- begin;
-- drop trigger if exists trg_bullsnote_notes_server_updated_at on public.bullsnote_notes;
-- drop trigger if exists trg_bullsnote_projects_server_updated_at on public.bullsnote_projects;
-- drop trigger if exists trg_bullsnote_note_history_server_at on public.bullsnote_note_history;
-- drop function if exists public.bullsnote_touch_server_updated_at();
-- drop function if exists public.bullsnote_touch_history_server_at();
-- drop index if exists public.idx_bullsnote_notes_user_server;
-- drop index if exists public.idx_bullsnote_projects_user_server;
-- alter table public.bullsnote_notes drop column if exists server_updated_at;
-- alter table public.bullsnote_projects drop column if exists server_updated_at;
-- grant update on table public.bullsnote_note_history to authenticated;  -- 마이그레이션 전(PR 10) 권한으로 복원. 새 schema.sql은 처음부터 UPDATE를 주지 않음
-- notify pgrst, 'reload schema';
-- commit;
-- (컬럼을 지우면 새 앱은 기기 시각 커서로 자동 전환됩니다)
