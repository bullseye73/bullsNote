// MODEL: 신규(미확인) 노트·할일 추적 서비스 및 PWA Badging API / Electron 앱 뱃지 연동
export const UNREAD_BADGE_STORAGE_KEY = 'bullsnote.unreadBadgeState.v1';

export interface UnreadBadgeState {
  initialized: boolean;
  knownNoteIds: string[];
  knownTaskIds: string[];
  unreadNoteIds: string[];
  unreadTaskIds: string[];
}

export function createEmptyUnreadBadgeState(): UnreadBadgeState {
  return {
    initialized: false,
    knownNoteIds: [],
    knownTaskIds: [],
    unreadNoteIds: [],
    unreadTaskIds: [],
  };
}

function uniqueStrings(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item === 'string' && item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function loadUnreadBadgeState(): UnreadBadgeState {
  try {
    if (typeof localStorage === 'undefined') return createEmptyUnreadBadgeState();
    const raw = localStorage.getItem(UNREAD_BADGE_STORAGE_KEY);
    if (!raw) return createEmptyUnreadBadgeState();
    const parsed = JSON.parse(raw) as Partial<UnreadBadgeState>;
    if (!parsed || typeof parsed !== 'object') return createEmptyUnreadBadgeState();
    return {
      initialized: Boolean(parsed.initialized),
      knownNoteIds: uniqueStrings(parsed.knownNoteIds),
      knownTaskIds: uniqueStrings(parsed.knownTaskIds),
      unreadNoteIds: uniqueStrings(parsed.unreadNoteIds),
      unreadTaskIds: uniqueStrings(parsed.unreadTaskIds),
    };
  } catch {
    return createEmptyUnreadBadgeState();
  }
}

export function saveUnreadBadgeState(state: UnreadBadgeState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(UNREAD_BADGE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / private mode errors */
  }
}

export interface ReconcileOptions {
  /** 현재 사용자가 열람 중인 노트/할일 ID (생성 직후 바로 열려있으면 미확인으로 추가하지 않음) */
  activeNoteId?: string | null;
  /** 강제로 현재 목록을 baseline(모두 읽음)으로 초기화 */
  forceBaseline?: boolean;
}

/**
 * 현재 노트/할일 ID 목록을 기준으로 baseline 초기화, 신규 항목 감지, 삭제 항목 정리를 수행한다.
 */
export function reconcileUnreadBadgeState(
  prev: UnreadBadgeState,
  currentNoteIds: string[],
  currentTaskIds: string[],
  options: ReconcileOptions = {},
): UnreadBadgeState {
  const cleanNoteIds = uniqueStrings(currentNoteIds);
  const cleanTaskIds = uniqueStrings(currentTaskIds);
  const activeId = options.activeNoteId ?? null;

  // 최초 실행(또는 강제 baseline): 기존 항목을 모두 읽음(known)으로 등록
  if (!prev.initialized || options.forceBaseline) {
    return {
      initialized: true,
      knownNoteIds: cleanNoteIds,
      knownTaskIds: cleanTaskIds,
      unreadNoteIds: [],
      unreadTaskIds: [],
    };
  }

  const currentNoteSet = new Set(cleanNoteIds);
  const currentTaskSet = new Set(cleanTaskIds);
  const knownNoteSet = new Set(prev.knownNoteIds);
  const knownTaskSet = new Set(prev.knownTaskIds);

  // 삭제된 항목은 미확인 목록에서 자동 제거
  const nextUnreadNotes = prev.unreadNoteIds.filter((id) => currentNoteSet.has(id) && id !== activeId);
  const nextUnreadTasks = prev.unreadTaskIds.filter((id) => currentTaskSet.has(id) && id !== activeId);
  const unreadNoteSet = new Set(nextUnreadNotes);
  const unreadTaskSet = new Set(nextUnreadTasks);

  // 새로 유입된 노트 감지
  for (const id of cleanNoteIds) {
    if (!knownNoteSet.has(id) && id !== activeId && !unreadNoteSet.has(id)) {
      nextUnreadNotes.push(id);
      unreadNoteSet.add(id);
    }
  }

  // 새로 유입된 할일 감지
  for (const id of cleanTaskIds) {
    if (!knownTaskSet.has(id) && id !== activeId && !unreadTaskSet.has(id)) {
      nextUnreadTasks.push(id);
      unreadTaskSet.add(id);
    }
  }

  return {
    initialized: true,
    knownNoteIds: cleanNoteIds,
    knownTaskIds: cleanTaskIds,
    unreadNoteIds: nextUnreadNotes,
    unreadTaskIds: nextUnreadTasks,
  };
}

export function markNoteAsReadInState(prev: UnreadBadgeState, noteId: string): UnreadBadgeState {
  if (!noteId) return prev;
  const hasUnreadNote = prev.unreadNoteIds.includes(noteId);
  const hasUnreadTask = prev.unreadTaskIds.includes(noteId);
  const hasKnownNote = prev.knownNoteIds.includes(noteId);

  if (!hasUnreadNote && !hasUnreadTask && hasKnownNote) {
    return prev;
  }

  return {
    ...prev,
    knownNoteIds: hasKnownNote ? prev.knownNoteIds : [...prev.knownNoteIds, noteId],
    unreadNoteIds: hasUnreadNote ? prev.unreadNoteIds.filter((id) => id !== noteId) : prev.unreadNoteIds,
    unreadTaskIds: hasUnreadTask ? prev.unreadTaskIds.filter((id) => id !== noteId) : prev.unreadTaskIds,
  };
}

export function markTaskAsReadInState(prev: UnreadBadgeState, taskId: string): UnreadBadgeState {
  if (!taskId) return prev;
  const hasUnreadTask = prev.unreadTaskIds.includes(taskId);
  const hasUnreadNote = prev.unreadNoteIds.includes(taskId);
  const hasKnownTask = prev.knownTaskIds.includes(taskId);

  if (!hasUnreadTask && !hasUnreadNote && hasKnownTask) {
    return prev;
  }

  return {
    ...prev,
    knownTaskIds: hasKnownTask ? prev.knownTaskIds : [...prev.knownTaskIds, taskId],
    unreadTaskIds: hasUnreadTask ? prev.unreadTaskIds.filter((id) => id !== taskId) : prev.unreadTaskIds,
    unreadNoteIds: hasUnreadNote ? prev.unreadNoteIds.filter((id) => id !== taskId) : prev.unreadNoteIds,
  };
}

export function markAllAsReadInState(prev: UnreadBadgeState): UnreadBadgeState {
  if (prev.unreadNoteIds.length === 0 && prev.unreadTaskIds.length === 0) {
    return prev;
  }
  return {
    ...prev,
    unreadNoteIds: [],
    unreadTaskIds: [],
  };
}

export interface SyncAppBadgeOptions {
  updateDocumentTitle?: boolean;
}

/**
 * PWA Badging API(navigator.setAppBadge / clearAppBadge), Electron OS 뱃지(window.bullsNote.badge.setCount),
 * 그리고 document.title에 총 미확인 갯수를 안전하게 동기화한다.
 */
export function syncAppBadge(totalCount: number, options: SyncAppBadgeOptions = {}): void {
  const safeCount = Number.isFinite(totalCount) ? Math.max(0, Math.floor(totalCount)) : 0;

  // 1. PWA Badging API
  try {
    if (typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & {
        setAppBadge?: (contents?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (safeCount > 0 && typeof nav.setAppBadge === 'function') {
        Promise.resolve(nav.setAppBadge(safeCount)).catch(() => {});
      } else if (safeCount === 0 && typeof nav.clearAppBadge === 'function') {
        Promise.resolve(nav.clearAppBadge()).catch(() => {});
      }
    }
  } catch {
    /* ignore unsupported browser errors */
  }

  // 2. Electron OS 앱 아이콘 뱃지
  try {
    if (typeof window !== 'undefined' && typeof window.bullsNote?.badge?.setCount === 'function') {
      Promise.resolve(window.bullsNote.badge.setCount(safeCount)).catch(() => {});
    }
  } catch {
    /* ignore */
  }

  // 3. 브라우저 탭 제목 (선택적)
  try {
    if (options.updateDocumentTitle !== false && typeof document !== 'undefined' && typeof document.title === 'string') {
      const cleanTitle = document.title.replace(/^\(\d+\)\s*/, '');
      document.title = safeCount > 0 ? `(${safeCount}) ${cleanTitle}` : cleanTitle;
    }
  } catch {
    /* ignore */
  }
}
