import { beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_CHANGE_OVERLAP_MS,
  SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS,
  SERVER_CURSOR_OVERLAP_MS,
  advanceSyncCursor,
  loadSyncCursor,
  planPull,
  saveSyncCursor,
} from '../SyncCursor';
import { createEmptyNote } from '../Note';
import { mergeNotesWithRemote } from '../SupabaseService';

describe('서버 시각 커서', () => {
  const NOW = 1_800_000_000_000;
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      configurable: true,
    });
  });

  const serverOpts = {
    hasLocalData: true,
    overlapMs: SERVER_CURSOR_OVERLAP_MS,
    fullResyncIntervalMs: SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS,
  };

  it('원격 커서(since)는 서버 시각, 업로드 판단(localSince)은 이 기기 시계 기준으로 나뉜다', () => {
    // 서버 시계가 이 기기보다 1시간 빠른 상황
    const state = { cursor: NOW + 3_600_000, lastFullAt: NOW - 1000, lastLocalSyncAt: NOW - 5000 };
    const plan = planPull(state, NOW, serverOpts);
    expect(plan.since).toBe(NOW + 3_600_000 - SERVER_CURSOR_OVERLAP_MS);
    expect(plan.localSince).toBe(NOW - 5000 - LOCAL_CHANGE_OVERLAP_MS);
  });

  it('이전 버전 커서(lastLocalSyncAt 없음)는 예전처럼 since를 업로드 기준으로 쓴다', () => {
    const plan = planPull({ cursor: NOW - 1000, lastFullAt: NOW - 1000 }, NOW, serverOpts);
    expect(plan.localSince).toBe(plan.since);
  });

  it('전체 pull이면 since·localSince 모두 null', () => {
    expect(planPull(null, NOW, serverOpts)).toEqual({ since: null, localSince: null });
    const stale = { cursor: 1, lastFullAt: NOW - SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS - 1, lastLocalSyncAt: NOW };
    expect(planPull(stale, NOW, serverOpts)).toEqual({ since: null, localSince: null });
  });

  it('서버 커서는 24시간이 지나도 전체 pull을 하지 않는다 (7일 안전장치만)', () => {
    const state = { cursor: NOW, lastFullAt: NOW - 2 * 24 * 60 * 60_000, lastLocalSyncAt: NOW };
    expect(planPull(state, NOW, serverOpts).since).not.toBeNull();
  });

  it('advanceSyncCursor는 이번 동기화 시작 시각을 lastLocalSyncAt으로 남기고, 저장·복원된다', () => {
    const next = advanceSyncCursor({ cursor: 10, lastFullAt: 5 }, { full: false, updatedAts: [20], now: NOW });
    expect(next).toEqual({ cursor: 20, lastFullAt: 5, lastLocalSyncAt: NOW });
    saveSyncCursor('t', next);
    expect(loadSyncCursor('t')).toEqual(next);
  });

  it('손상된 lastLocalSyncAt은 무시하고 나머지는 복원한다', () => {
    store.set('bullsnote.syncCursor.t', JSON.stringify({ cursor: 1, lastFullAt: 2, lastLocalSyncAt: 'x' }));
    expect(loadSyncCursor('t')).toEqual({ cursor: 1, lastFullAt: 2 });
  });

  it('늦게 올라온 오프라인 편집: 기기 시각(updated_at)은 커서보다 과거여도 서버 시각으로는 새 행이라 받는다', () => {
    // 다른 기기가 10:00에 오프라인 편집 → 15:00 업로드. 이 기기는 12:00에 동기화해 커서 = 12:00(서버)
    const H = 3_600_000;
    const cursor = NOW + 12 * H;
    const remoteRows = [
      {
        id: 'late',
        data: { ...createEmptyNote({ id: 'late', title: '오프라인 편집' }), updatedAt: NOW + 10 * H },
        updated_at: NOW + 10 * H,
        server_updated_at: NOW + 15 * H,
        deleted: false,
      },
    ];
    const { since } = planPull({ cursor, lastFullAt: NOW, lastLocalSyncAt: NOW + 12 * H }, NOW + 16 * H, serverOpts);
    // 서버 필터(server_updated_at > since)를 통과
    const received = remoteRows.filter((r) => r.server_updated_at > (since ?? 0));
    expect(received.map((r) => r.id)).toEqual(['late']);
    // 기기 시각 기준이었다면 놓쳤을 행
    expect(remoteRows.filter((r) => r.updated_at > (since ?? 0))).toEqual([]);
    // 로컬 구버전보다 최신이면 병합에 반영된다
    const local = { ...createEmptyNote({ id: 'late', title: '이전 내용' }), updatedAt: NOW + 9 * H };
    const merged = mergeNotesWithRemote([local], received, { partialSince: NOW + 12 * H });
    expect(merged.notes.find((n) => n.id === 'late')?.title).toBe('오프라인 편집');
  });

  it('증분 병합의 업로드 판단은 이 기기 시계 기준: 서버 시계가 빨라도 마지막 동기화 이후 로컬 수정은 올린다', () => {
    const local = { ...createEmptyNote({ id: 'a', title: '로컬 수정' }), updatedAt: NOW - 1000 };
    const plan = planPull(
      { cursor: NOW + 3_600_000, lastFullAt: NOW - 10_000, lastLocalSyncAt: NOW - 120_000 },
      NOW,
      serverOpts,
    );
    // since(서버 시각)를 업로드 기준으로 썼다면 로컬 수정이 빠졌을 상황
    expect(local.updatedAt).toBeLessThan(plan.since!);
    const res = mergeNotesWithRemote([local], [], { partialSince: plan.localSince });
    expect(res.toPush.map((n) => n.id)).toEqual(['a']);
  });
});
