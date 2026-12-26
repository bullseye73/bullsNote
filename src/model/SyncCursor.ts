/**
 * 클라우드 증분 동기화 커서.
 *
 * 매 동기화마다 전체 데이터를 내려받으면 egress(전송량) 한도를 빠르게 소진하므로,
 * 마지막으로 받은 행의 updated_at(커서) 이후 변경분만 받는다.
 *
 * updated_at은 각 기기 시계 기준이라 기기 간 시계 차이·늦게 올라온 오프라인 수정분을
 * 놓칠 수 있다. 이를 보정하기 위해
 *  - 커서에서 SYNC_CURSOR_OVERLAP_MS 만큼 겹쳐서 조회하고
 *  - FULL_RESYNC_INTERVAL_MS 마다 한 번은 전체를 받는다.
 */

export interface SyncCursorState {
  /** 지금까지 받은 원격 행의 최대 updated_at (ms) */
  cursor: number;
  /** 마지막 전체 pull 시각 (ms, 로컬 시계) */
  lastFullAt: number;
}

export const SYNC_CURSOR_OVERLAP_MS = 10 * 60_000;
export const FULL_RESYNC_INTERVAL_MS = 24 * 60 * 60_000;

/** since=null 이면 전체 pull, 숫자면 updated_at > since 인 행만 pull */
export function planPull(
  state: SyncCursorState | null,
  now: number,
  opts: {
    hasLocalData: boolean;
    /** 커서와 겹쳐 조회할 구간 (기본 10분) */
    overlapMs?: number;
    /** 전체 재동기화 주기 (기본 24시간, 서버 시각 커서처럼 보정이 필요 없으면 Infinity) */
    fullResyncIntervalMs?: number;
  },
): { since: number | null } {
  const overlapMs = opts.overlapMs ?? SYNC_CURSOR_OVERLAP_MS;
  const fullResyncIntervalMs = opts.fullResyncIntervalMs ?? FULL_RESYNC_INTERVAL_MS;
  if (!state || !opts.hasLocalData) return { since: null };
  if (now - state.lastFullAt > fullResyncIntervalMs) return { since: null };
  return { since: Math.max(0, state.cursor - overlapMs) };
}

export function advanceSyncCursor(
  prev: SyncCursorState | null,
  result: { full: boolean; updatedAts: number[]; now: number },
): SyncCursorState {
  let maxSeen = result.full ? 0 : (prev?.cursor ?? 0);
  for (const t of result.updatedAts) {
    const n = Number(t);
    if (Number.isFinite(n) && n > maxSeen) maxSeen = n;
  }
  return {
    cursor: maxSeen,
    lastFullAt: result.full ? result.now : (prev?.lastFullAt ?? 0),
  };
}

const storageKey = (scope: string) => `bullsnote.syncCursor.${scope}`;

export function loadSyncCursor(scope: string): SyncCursorState | null {
  try {
    const raw = localStorage.getItem(storageKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncCursorState>;
    if (typeof parsed.cursor !== 'number' || typeof parsed.lastFullAt !== 'number') return null;
    return { cursor: parsed.cursor, lastFullAt: parsed.lastFullAt };
  } catch {
    return null;
  }
}

export function saveSyncCursor(scope: string, state: SyncCursorState): void {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

/** 최소 간격(ms) 안의 반복 호출을 걸러내는 게이트 (포커스·탭 전환 등 이벤트 폭주 방지) */
export function createMinGapGate(minGapMs: number): { tryPass(now?: number): boolean } {
  let last = Number.NEGATIVE_INFINITY;
  return {
    tryPass(now = Date.now()) {
      if (now - last < minGapMs) return false;
      last = now;
      return true;
    },
  };
}
