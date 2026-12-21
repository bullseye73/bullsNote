import { MAX_HISTORY, Note, NoteSnapshot } from './Note';

/**
 * 노트 이력(스냅샷)의 클라우드 분리 동기화.
 *
 * 이력은 노트 본문 행(bullsnote_notes.data)에서 빼고 bullsnote_note_history 테이블에
 * 스냅샷 1개 = 1행으로 저장한다. 스냅샷은 저장 후 바뀌지 않으므로(insert-only)
 * 서버가 넣는 server_at 기준으로 증분 조회할 수 있다.
 */

/** bullsnote_note_history 행 (조회 결과) */
export interface RemoteNoteHistoryRow {
  note_id: string;
  saved_at: number;
  snapshot: Partial<Omit<NoteSnapshot, 'savedAt'>> | null;
  server_at?: number;
}

/** bullsnote_note_history 행 (업로드용) */
export interface NoteHistoryUpsertRow {
  user_id: string;
  note_id: string;
  saved_at: number;
  snapshot: NoteSnapshot;
}

/** 두 이력 목록을 savedAt 기준으로 합친다 (앞쪽 우선, 최신순, 최대 max개) */
export function mergeSnapshots(primary: NoteSnapshot[], secondary: NoteSnapshot[], max = MAX_HISTORY): NoteSnapshot[] {
  const seen = new Set<number>();
  const out: NoteSnapshot[] = [];
  for (const s of [...(primary || []), ...(secondary || [])]) {
    if (!s || typeof s.savedAt !== 'number' || seen.has(s.savedAt)) continue;
    seen.add(s.savedAt);
    out.push(s);
  }
  out.sort((a, b) => b.savedAt - a.savedAt);
  return out.slice(0, max);
}

/**
 * 업로드할 스냅샷: 기준 시각(마지막으로 동기화된 updatedAt)이 없으면 전체, 있으면 그 시각 이후 것만.
 * 같은 밀리초에 만든 스냅샷이 빠지지 않도록 경계값(>=)도 포함한다 (서버가 중복은 무시).
 */
export function selectSnapshotsToPush(note: Note, baselineUpdatedAt: number | undefined): NoteSnapshot[] {
  const history = Array.isArray(note.history) ? note.history : [];
  if (typeof baselineUpdatedAt !== 'number') return history;
  return history.filter((s) => s.savedAt >= baselineUpdatedAt);
}

/** 노트 본문 행에 넣을 데이터 (이력 제외) */
export function stripHistoryForCloud(note: Note): Note {
  return { ...note, history: [] };
}

export function snapshotToRow(userId: string, noteId: string, snapshot: NoteSnapshot): NoteHistoryUpsertRow {
  return { user_id: userId, note_id: noteId, saved_at: snapshot.savedAt, snapshot };
}

export function snapshotFromRow(row: RemoteNoteHistoryRow): NoteSnapshot {
  const s = row.snapshot || {};
  return {
    title: typeof s.title === 'string' ? s.title : '',
    content: typeof s.content === 'string' ? s.content : '',
    tags: Array.isArray(s.tags) ? s.tags : [],
    savedAt: Number(row.saved_at),
  };
}

/** 원격 이력 행을 로컬 노트에 합친다. 로컬에 없는(삭제된) 노트의 행은 무시한다. */
export function applyRemoteHistory(notes: Note[], rows: RemoteNoteHistoryRow[]): { notes: Note[]; changed: boolean } {
  if (rows.length === 0) return { notes, changed: false };

  const byNote = new Map<string, NoteSnapshot[]>();
  for (const row of rows) {
    if (!row || typeof row.note_id !== 'string') continue;
    const list = byNote.get(row.note_id) ?? [];
    list.push(snapshotFromRow(row));
    byNote.set(row.note_id, list);
  }

  let changed = false;
  const next = notes.map((note) => {
    const incoming = byNote.get(note.id);
    if (!incoming) return note;
    const known = new Set((note.history || []).map((s) => s.savedAt));
    if (incoming.every((s) => known.has(s.savedAt))) return note;
    changed = true;
    return { ...note, history: mergeSnapshots(note.history || [], incoming) };
  });

  return { notes: changed ? next : notes, changed };
}
