/**
 * 클라우드 증분 동기화 커서.
 *
 * 매 동기화마다 전체 데이터를 내려받으면 egress(전송량) 한도를 빠르게 소진하므로,
 * 마지막으로 받은 행의 updated_at(커서) 이후 변경분만 받는다.
 *
 * 기본 커서는 서버가 매기는 시각(server_updated_at)이라 기기 시계 차이나 늦게 올라온
 * 오프라인 수정분에 영향을 받지 않는다. 겹침(overlap)은 커밋 순서 차이만 보정한다.
 * 마이그레이션 전이라 서버 시각 컬럼이 없으면 기기 시각(updated_at) 커서로 동작하며,
 * 이때는 커서에서 SYNC_CURSOR_OVERLAP_MS 만큼 겹쳐 조회하고 FULL_RESYNC_INTERVAL_MS 마다 전체를 받는다.
 *
 * 업로드 대상(로컬 변경분) 판단은 서버 커서와 시계가 다르므로, 이 기기 시계로 기록한
 * 마지막 동기화 시각(lastLocalSyncAt) 기준으로 한다.
 */

export interface SyncCursorState {
  /** 지금까지 받은 원격 행의 최대 updated_at (ms) */
  cursor: number;
  /** 마지막 전체 pull 시각 (ms, 로컬 시계) */
  lastFullAt: number;
  /** 마지막으로 성공한 동기화의 시작 시각 (ms, 이 기기 시계). 로컬 변경분 업로드 판단용 */
  lastLocalSyncAt?: number;
}

export const SYNC_CURSOR_OVERLAP_MS = 10 * 60_000;
export const FULL_RESYNC_INTERVAL_MS = 24 * 60 * 60_000;
/** 서버 시각 커서의 겹침 구간: 커밋 순서 차이만 보정하면 된다 */
export const SERVER_CURSOR_OVERLAP_MS = 60_000;
/** 서버 시각 커서는 시계 보정이 필요 없어 전체 재동기화는 안전장치로 7일에 한 번만 */
export const SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS = 7 * 24 * 60 * 60_000;
/** 로컬 변경분 판단의 겹침 구간 (같은 기기 시계라 짧아도 되지만 여유를 둔다) */
export const LOCAL_CHANGE_OVERLAP_MS = 60_000;

/**
 * since=null 이면 전체 pull, 숫자면 커서 컬럼 > since 인 행만 pull.
 * localSince는 증분 병합에서 "응답에 없는 로컬 항목"을 업로드할지 판단하는 기준(이 기기 시계)이다.
 */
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
): { since: number | null; localSince: number | null } {
  const overlapMs = opts.overlapMs ?? SYNC_CURSOR_OVERLAP_MS;
  const fullResyncIntervalMs = opts.fullResyncIntervalMs ?? FULL_RESYNC_INTERVAL_MS;
  if (!state || !opts.hasLocalData) return { since: null, localSince: null };
  if (now - state.lastFullAt > fullResyncIntervalMs) return { since: null, localSince: null };
  const since = Math.max(0, state.cursor - overlapMs);
  // 이전 버전 커서(lastLocalSyncAt 없음)는 예전처럼 원격 커서를 기준으로 삼는다
  const localSince =
    typeof state.lastLocalSyncAt === 'number' && Number.isFinite(state.lastLocalSyncAt)
      ? Math.max(0, state.lastLocalSyncAt - LOCAL_CHANGE_OVERLAP_MS)
      : since;
  return { since, localSince };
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
    lastLocalSyncAt: result.now,
  };
}

const storageKey = (scope: string) => `bullsnote.syncCursor.${scope}`;

export function loadSyncCursor(scope: string): SyncCursorState | null {
  try {
    const raw = localStorage.getItem(storageKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncCursorState>;
    if (typeof parsed.cursor !== 'number' || typeof parsed.lastFullAt !== 'number') return null;
    if (!Number.isFinite(parsed.cursor) || !Number.isFinite(parsed.lastFullAt)) return null;
    const state: SyncCursorState = { cursor: parsed.cursor, lastFullAt: parsed.lastFullAt };
    if (typeof parsed.lastLocalSyncAt === 'number' && Number.isFinite(parsed.lastLocalSyncAt)) {
      state.lastLocalSyncAt = parsed.lastLocalSyncAt;
    }
    return state;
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
