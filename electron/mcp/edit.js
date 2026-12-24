// MCP 서버용 노트·할일 찾기/수정 규칙 (순수 함수, 의존성 없음)
// 앱의 TypeScript 모델을 가져올 수 없어 필요한 규칙만 같은 기준으로 옮겨 둔다.
// - 상태 변경·원본 체크박스: src/model/TodoService.ts (syncTodoStatusToSourceNote)
// - 마감일·알림: src/model/PlannerService.ts (resolveTaskSchedulePatch / buildDueDateMorningReminder)
// electron/mcp/__tests__/edit.test.ts 가 앱과 같은 결과인지 확인한다.
'use strict';

const {
  TODO_PROJECT_ID,
  STATUS_TO_GROUP_ID,
  GROUP_ID_TO_STATUS,
  toIsoDate,
  parseIsoDate,
  resolveDueDate,
  parseTime,
  effectiveStatus,
  trimBody,
} = require('./todos');

const STATUSES = ['todo', 'doing', 'done', 'drop'];
const STATUS_COLOR = { todo: 'blue', doing: 'yellow', done: 'mint', drop: 'gray' };
const STATUS_LABEL = { todo: '대기', doing: '진행 중', done: '완료', drop: '중단' };
const MEMO_HEADING_RE = /^#{1,6}[ \t]+📝 세부 내용 및 작업 메모[ \t]*$/m;
/** 이보다 긴 줄은 할일 제목과 같을 수 없으므로 비교하지 않는다 (정규식 시간이 길어지는 것도 막는다) */
const MAX_CHECK_LINE = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');
const formatDateTime = (ms) => {
  const d = new Date(ms);
  return `${toIsoDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const isSystemGroup = (meta) => Boolean(meta.systemGroupType || GROUP_ID_TO_STATUS[meta.id]);
const isTodo = (meta) => meta.projectId === TODO_PROJECT_ID && !isSystemGroup(meta);

// ---------------------------------------------------------------------------
// 파일 수정
// ---------------------------------------------------------------------------

/** frontmatter 에서 patch 의 키만 바꾼다. 나머지 줄(고정·댓글·첨부 등)과 본문은 원문 그대로 둔다 */
function patchNoteFile(text, patch, body) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('노트 파일 형식이 올바르지 않습니다.');
  const rest = new Map(Object.entries(patch));
  const lines = m[1].split(/\r?\n/).map((line) => {
    const idx = line.indexOf(':');
    const key = idx < 0 ? '' : line.slice(0, idx).trim();
    if (!rest.has(key)) return line;
    const value = rest.get(key);
    rest.delete(key);
    return `${key}: ${JSON.stringify(value)}`;
  });
  for (const [key, value] of rest) lines.push(`${key}: ${JSON.stringify(value)}`);
  const nextBody = body === undefined ? m[2] : `\n${body.trimEnd()}\n`;
  return `---\n${lines.join('\n')}\n---\n${nextBody}`;
}

/** 본문 수정: 전체 교체(content) · 덧붙이기(append) · 일부 바꾸기(oldText -> newText) 중 하나 */
function editBody(body, { content, append, oldText, newText }) {
  const norm = (v) => v.replace(/\r\n/g, '\n');
  if (typeof content === 'string') {
    const next = trimBody(norm(content));
    if (!next.trim()) throw new Error('content 는 비어 있을 수 없습니다.');
    return next;
  }
  if (typeof append === 'string') {
    const extra = norm(append).trim();
    if (!extra) throw new Error('append 는 비어 있을 수 없습니다.');
    return body ? `${body}\n\n${extra}` : extra;
  }
  if (!oldText) throw new Error('oldText 는 비어 있을 수 없습니다.');
  if (typeof newText !== 'string') throw new Error('oldText 를 쓰려면 newText 도 보내주세요 (지우려면 빈 문자열).');
  const base = norm(body);
  const parts = base.split(norm(oldText));
  if (parts.length === 1) throw new Error('oldText 를 본문에서 찾을 수 없습니다. read_note 로 현재 본문을 확인해주세요.');
  if (parts.length > 2) throw new Error(`oldText 가 본문의 ${parts.length - 1}곳에 있습니다. 앞뒤 문장을 더 포함해 한 곳만 가리키게 해주세요.`);
  return parts.join(norm(newText));
}

/** 할일 메모 교체. 노트에서 만든 할일은 원본 링크가 있는 머리말을 남기고 메모 부분만 바꾼다 */
function replaceMemo(body, memo) {
  const clean = memo.replace(/\r\n/g, '\n').trim();
  const m = MEMO_HEADING_RE.exec(body);
  const fromNote = m && /#note-[A-Za-z0-9_-]+/.test(body.slice(0, m.index));
  return fromNote ? `${body.slice(0, m.index + m[0].length)}\n\n${clean}` : clean;
}

// ---------------------------------------------------------------------------
// 찾기
// ---------------------------------------------------------------------------

const fold = (s) => String(s || '').normalize('NFC').toLowerCase();

function snippet(body, words) {
  const text = body.normalize('NFC').replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  const hits = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0);
  const start = Math.max(0, (hits.length > 0 ? Math.min(...hits) : 0) - 40);
  const cut = text.slice(start, start + 140);
  return `${start > 0 ? '…' : ''}${cut}${start + 140 < text.length ? '…' : ''}`;
}

/** notes: { meta, body }[] -> 모든 단어가 들어 있는 노트. 제목 일치 우선, 그다음 최근 수정 순 */
function searchNotes(notes, { query, type }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return notes
    .filter(({ meta }) => !isSystemGroup(meta) && (type === 'todo' ? isTodo(meta) : type === 'note' ? !isTodo(meta) : true))
    .map((n) => ({ ...n, titleKey: fold(n.meta.title), bodyKey: fold(n.body) }))
    .filter((n) => words.every((w) => n.titleKey.includes(w) || n.bodyKey.includes(w)))
    .map((n) => ({ meta: n.meta, inTitle: words.every((w) => n.titleKey.includes(w)), snippet: snippet(n.body, words) }))
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0));
}

// ---------------------------------------------------------------------------
// 할일 일정
// ---------------------------------------------------------------------------

const CLEAR_WORDS = ['없음', 'none'];

/** 마감일·시각 변경 -> { todoMeta, reminder } */
function patchSchedule(meta, { dueDate, time }, status, now) {
  const current = meta.todoMeta || { status };
  const reminder = meta.reminder || null;
  const hasDue = dueDate !== undefined && dueDate !== null;
  const hasTime = time !== undefined && time !== null;
  if (hasDue && !String(dueDate).trim()) throw new Error('dueDate 가 비어 있습니다. 일정을 지우려면 "없음"을 보내주세요.');
  if (hasDue && CLEAR_WORDS.includes(String(dueDate).trim().toLowerCase())) {
    if (hasTime) throw new Error('일정을 지울 때는 time 을 함께 보낼 수 없습니다.');
    return { todoMeta: { ...current, startDate: null, dueDate: null, durationDays: null }, reminder: null };
  }
  const due = hasDue ? resolveDueDate(dueDate, toIsoDate(new Date(now))) : current.dueDate || null;
  if (!due) throw new Error('마감일이 없는 할일입니다. time 을 쓰려면 dueDate 도 함께 보내주세요.');

  let todoMeta = current;
  if (hasDue) {
    const startDate = current.startDate && current.startDate <= due ? current.startDate : due;
    const span = Math.round((parseIsoDate(due) - parseIsoDate(startDate)) / DAY_MS) + 1;
    // 영업일 기준 소요일은 공휴일 정보가 있는 앱이 시작일·마감일로 다시 계산한다
    const durationDays = startDate === due ? 1 : current.useWorkingDays === false ? span : null;
    todoMeta = { ...current, startDate, dueDate: due, durationDays };
  }

  const before = reminder && typeof reminder.targetAt === 'number' ? new Date(reminder.targetAt) : null;
  const [h, mi] = hasTime ? parseTime(time) : before ? [before.getHours(), before.getMinutes()] : [9, 0];
  const d = parseIsoDate(due);
  const targetAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi).getTime();
  return {
    todoMeta,
    reminder: {
      ...(reminder || { repeat: 'none', syncToCalendar: true }),
      targetAt,
      dismissed: status === 'done' || status === 'drop' || targetAt <= now,
      snoozedUntil: null,
    },
  };
}

// ---------------------------------------------------------------------------
// 할일 상태
// ---------------------------------------------------------------------------

/** 할일과 하위 할일의 상태 변경 -> Map<id, frontmatter patch>. metas: 모든 노트 frontmatter */
function patchStatus(root, status, metas, now) {
  const byId = new Map(metas.map((n) => [n.id, n]));
  const children = new Map();
  for (const n of metas) {
    if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) || []), n]);
  }
  const targets = new Map([[root.id, root]]);
  for (const n of targets.values()) {
    for (const c of children.get(n.id) || []) if (isTodo(c)) targets.set(c.id, c);
  }
  const out = new Map();
  for (const n of targets.values()) {
    const isChild = Boolean(n.parentId && !GROUP_ID_TO_STATUS[n.parentId] && byId.has(n.parentId));
    const old = n.todoMeta || {};
    out.set(n.id, {
      parentId: isChild ? n.parentId : STATUS_TO_GROUP_ID[status],
      color: STATUS_COLOR[status],
      tags: [...new Set([...(Array.isArray(n.tags) ? n.tags : []).filter((t) => !STATUSES.includes(t) && t !== old.status), status])],
      todoMeta: {
        ...old,
        status,
        completedAt: status === 'done' ? old.completedAt || now : null,
        droppedAt: status === 'drop' ? old.droppedAt || now : null,
      },
    });
  }
  return out;
}

/** 할일의 원본 노트 id (todoMeta 우선, 없으면 본문의 #note- 링크) */
function sourceNoteId(meta, body) {
  if (meta.todoMeta && meta.todoMeta.sourceNoteId) return meta.todoMeta.sourceNoteId;
  const m = /#note-([a-zA-Z0-9_-]+)/.exec(body);
  return m ? m[1] : null;
}

const stripSuffix = (text) => text.replace(/\s*\((완료|중단|취소):\s*[\d\s\-:]+\)/g, '').trim();
const unstrike = (text) => text.trim().replace(/^~~([\s\S]*)~~$/, '$1');

/** 제목 비교용: Markdown 꾸밈과 완료/중단 표시를 뺀 글자 */
function matchKey(text) {
  return stripSuffix(unstrike(text))
    .replace(/^\s*(?:[-*+]\s+)?\[\s*[xX]?\s*\]\s*/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\\([^\w\s])/g, '$1')
    .replace(/~~|\*+|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');
}

/** 원본 노트 본문에서 titles 와 같은 체크리스트 줄의 체크·완료/중단 표시를 바꾼다. 바뀐 게 없으면 null */
function syncSourceChecklist(body, titles, status, now) {
  const wanted = new Set(titles.filter((t) => t.length <= MAX_CHECK_LINE).map(matchKey).filter(Boolean));
  const stamp = formatDateTime(now);
  let changed = false;
  let fence = null;
  const lines = body.split('\n').map((line) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length)) fence = null;
      return line;
    }
    if (f) {
      fence = f[1];
      return line;
    }
    if (line.length > MAX_CHECK_LINE) return line;
    const m = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)?)\[\s*[xX]?\s*\]\s+(.+?)\s*$/.exec(line);
    if (!m || !wanted.has(matchKey(m[2]))) return line;
    const text = stripSuffix(unstrike(m[2]));
    const next =
      status === 'done'
        ? `${m[1]}[x] ${text} (완료: ${stamp})`
        : status === 'drop'
          ? `${m[1]}[ ] ~~${text} (중단: ${stamp})~~`
          : `${m[1]}[ ] ${text}`;
    if (next !== line) changed = true;
    return next;
  });
  return changed ? lines.join('\n') : null;
}

module.exports = {
  STATUSES,
  STATUS_LABEL,
  formatDateTime,
  isSystemGroup,
  isTodo,
  effectiveStatus,
  patchNoteFile,
  editBody,
  replaceMemo,
  searchNotes,
  patchSchedule,
  patchStatus,
  sourceNoteId,
  syncSourceChecklist,
};
