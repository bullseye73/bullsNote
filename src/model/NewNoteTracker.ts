// MODEL: 신규/미확인 노트·할일 추적 헬퍼 (baseline 타임스탬프 + 개별 확인 ID 기록)
import { DEFAULT_PROJECT_ID, Note, TreeNode } from './Note';

export const SEEN_NOTES_STORAGE_KEY = 'bullsnote.notes.seenState.v1';
export const MAX_SEEN_IDS = 500;

export interface SeenNotesState {
  baselineAt: number;
  seenIds: Record<string, number>;
}

function sanitizeSeenIds(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === 'string' && key && typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    }
  }
  return out;
}

export function saveSeenState(state: SeenNotesState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SEEN_NOTES_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / private mode errors */
  }
}

export function loadSeenState(now?: number): SeenNotesState {
  const fallbackNow = now ?? Date.now();
  try {
    if (typeof localStorage === 'undefined') {
      return { baselineAt: fallbackNow, seenIds: {} };
    }
    const raw = localStorage.getItem(SEEN_NOTES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SeenNotesState>;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.baselineAt === 'number' &&
        Number.isFinite(parsed.baselineAt)
      ) {
        return {
          baselineAt: parsed.baselineAt,
          seenIds: sanitizeSeenIds(parsed.seenIds),
        };
      }
    }
  } catch {
    /* fallthrough to initialize */
  }

  const initial: SeenNotesState = { baselineAt: fallbackNow, seenIds: {} };
  saveSeenState(initial);
  return initial;
}

export function isNoteNew(note: Note, state: SeenNotesState): boolean {
  if (note.systemGroupType) return false;
  const seenAt = state.seenIds[note.id];
  if (seenAt !== undefined) {
    return note.updatedAt > seenAt;
  }
  return note.createdAt > state.baselineAt || note.updatedAt > state.baselineAt;
}

export function markNoteSeen(
  state: SeenNotesState,
  noteId: string,
  now?: number,
): SeenNotesState {
  if (!noteId) return state;
  const ts = Math.max(now ?? Date.now(), state.seenIds[noteId] ?? 0);
  const nextSeenIds: Record<string, number> = {
    ...state.seenIds,
    [noteId]: ts,
  };

  const entries = Object.entries(nextSeenIds);
  if (entries.length > MAX_SEEN_IDS) {
    entries.sort((a, b) => a[1] - b[1]);
    const trimmed = entries.slice(entries.length - MAX_SEEN_IDS);
    const pruned: Record<string, number> = {};
    for (const [k, v] of trimmed) {
      pruned[k] = v;
    }
    return { baselineAt: state.baselineAt, seenIds: pruned };
  }

  return { baselineAt: state.baselineAt, seenIds: nextSeenIds };
}

export function markAllNotesSeen(now?: number): SeenNotesState {
  return {
    baselineAt: now ?? Date.now(),
    seenIds: {},
  };
}

export function countNewNotesByProject(
  notes: Note[],
  state: SeenNotesState,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const note of notes) {
    if (!isNoteNew(note, state)) continue;
    const pid = note.projectId || DEFAULT_PROJECT_ID;
    counts.set(pid, (counts.get(pid) ?? 0) + 1);
  }
  return counts;
}

export function countNewDescendants(
  node: TreeNode,
  state: SeenNotesState,
): number {
  let count = 0;
  for (const child of node.children) {
    if (isNoteNew(child.note, state)) {
      count += 1;
    }
    if (child.children.length > 0) {
      count += countNewDescendants(child, state);
    }
  }
  return count;
}
