-- BullsNote: 기존 노트 안의 이력(data.history)을 bullsnote_note_history 테이블로 옮기는 1회성 스크립트
-- 먼저 supabase/schema.sql 의 "8. 노트 이력" 섹션을 실행한 뒤 이 스크립트를 실행하세요.
-- 여러 번 실행해도 안전합니다(중복 무시).
-- ※ 관리자(SQL Editor)용으로 '모든 사용자'를 한 번에 옮기는 스크립트입니다.
--   아래 INSERT와 UPDATE의 대상 범위가 같아야 하므로, 일부 사용자만 옮기려면 두 문장에 같은 user_id 조건을 넣으세요.
--
-- ※ 이력 스냅샷 속 인라인 Base64 이미지는 '[inline-image]'로 바꿉니다.
--   앱이 새 스냅샷을 만들 때 이미 같은 처리를 하고 있으며(withHistory), 현재 노트 본문 이미지는 그대로 둡니다.

begin;

insert into public.bullsnote_note_history (user_id, note_id, saved_at, snapshot)
select
  n.user_id,
  n.id,
  (s->>'savedAt')::bigint,
  jsonb_set(
    s,
    '{content}',
    to_jsonb(regexp_replace(coalesce(s->>'content', ''), 'data:image/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+', '[inline-image]', 'g'))
  )
from public.bullsnote_notes n
cross join lateral jsonb_array_elements(n.data->'history') s
where not n.deleted
  and jsonb_typeof(n.data->'history') = 'array'
  and (s->>'savedAt') ~ '^[0-9]+$'
on conflict (user_id, note_id, saved_at) do nothing;

-- 노트 행에서 이력 제거 (updated_at은 바꾸지 않아 기기들이 다시 내려받지 않게 한다)
update public.bullsnote_notes
set data = jsonb_set(data, '{history}', '[]'::jsonb)
where jsonb_typeof(data->'history') = 'array'
  and jsonb_array_length(data->'history') > 0;

commit;
