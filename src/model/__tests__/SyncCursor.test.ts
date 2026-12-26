import { describe, expect, it } from 'vitest';
import {
  FULL_RESYNC_INTERVAL_MS,
  SYNC_CURSOR_OVERLAP_MS,
  advanceSyncCursor,
  createMinGapGate,
  planPull,
} from '../SyncCursor';

describe('SyncCursor', () => {
  const NOW = 1_800_000_000_000;

  describe('planPull', () => {
    it('커서가 없으면 전체 pull(since=null)을 한다', () => {
      expect(planPull(null, NOW, { hasLocalData: true })).toMatchObject({ since: null });
    });

    it('로컬 데이터가 비어 있으면 커서가 있어도 전체 pull을 한다', () => {
      const state = { cursor: NOW - 1000, lastFullAt: NOW - 1000 };
      expect(planPull(state, NOW, { hasLocalData: false })).toMatchObject({ since: null });
    });

    it('마지막 전체 pull 후 24시간이 지나면 전체 pull을 한다', () => {
      const state = { cursor: NOW - 1000, lastFullAt: NOW - FULL_RESYNC_INTERVAL_MS - 1 };
      expect(planPull(state, NOW, { hasLocalData: true })).toMatchObject({ since: null });
    });

    it('겹침 구간·전체 재동기화 주기를 옵션으로 바꿀 수 있다 (전체 재동기화 끄기)', () => {
      const state = { cursor: 5000, lastFullAt: 0 };
      expect(
        planPull(state, NOW, { hasLocalData: true, overlapMs: 1000, fullResyncIntervalMs: Number.POSITIVE_INFINITY }),
      ).toMatchObject({ since: 4000 });
    });

    it('그 외에는 커서에서 겹침 구간을 뺀 시점 이후만 받는다', () => {
      const state = { cursor: NOW - 1000, lastFullAt: NOW - 60_000 };
      expect(planPull(state, NOW, { hasLocalData: true })).toMatchObject({
        since: NOW - 1000 - SYNC_CURSOR_OVERLAP_MS,
      });
    });
  });

  describe('advanceSyncCursor', () => {
    it('전체 pull이면 lastFullAt을 갱신하고 커서는 받은 행의 최대 updated_at이 된다', () => {
      const next = advanceSyncCursor(null, { full: true, updatedAts: [10, 30, 20], now: NOW });
      expect(next).toMatchObject({ cursor: 30, lastFullAt: NOW });
    });

    it('증분 pull이면 lastFullAt은 유지하고 커서는 뒤로 가지 않는다', () => {
      const prev = { cursor: 100, lastFullAt: 5 };
      expect(advanceSyncCursor(prev, { full: false, updatedAts: [50], now: NOW })).toMatchObject({
        cursor: 100,
        lastFullAt: 5,
      });
      expect(advanceSyncCursor(prev, { full: false, updatedAts: [150, 120], now: NOW })).toMatchObject({
        cursor: 150,
        lastFullAt: 5,
      });
    });

    it('받은 행이 없는 전체 pull이면 커서는 0이 된다', () => {
      expect(advanceSyncCursor(null, { full: true, updatedAts: [], now: NOW })).toMatchObject({
        cursor: 0,
        lastFullAt: NOW,
      });
    });
  });

  describe('createMinGapGate', () => {
    it('최소 간격 안의 재호출은 거부하고, 간격이 지나면 허용한다', () => {
      const gate = createMinGapGate(30_000);
      expect(gate.tryPass(NOW)).toBe(true);
      expect(gate.tryPass(NOW + 10_000)).toBe(false);
      expect(gate.tryPass(NOW + 30_000)).toBe(true);
    });
  });
});
