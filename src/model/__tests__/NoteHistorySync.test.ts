import { describe, expect, it } from 'vitest';
import { createEmptyNote, MAX_HISTORY, NoteSnapshot } from '../Note';
import {
  applyRemoteHistory,
  mergeSnapshots,
  selectSnapshotsToPush,
  snapshotFromRow,
  snapshotToRow,
  stripHistoryForCloud,
} from '../NoteHistorySync';

const snap = (savedAt: number, title = `v${savedAt}`): NoteSnapshot => ({
  title,
  content: `c${savedAt}`,
  tags: [],
  savedAt,
});

describe('NoteHistorySync', () => {
  describe('mergeSnapshots', () => {
    it('savedAt 기준으로 중복을 제거하고 최신순으로 정렬한다', () => {
      const merged = mergeSnapshots([snap(3), snap(1)], [snap(2), snap(3, '원격 중복')]);
      expect(merged.map((s) => s.savedAt)).toEqual([3, 2, 1]);
      expect(merged[0].title).toBe('v3'); // 앞쪽(로컬) 우선
    });

    it('최대 MAX_HISTORY개로 자른다', () => {
      const many = Array.from({ length: MAX_HISTORY + 5 }, (_, i) => snap(i + 1));
      const merged = mergeSnapshots(many, []);
      expect(merged).toHaveLength(MAX_HISTORY);
      expect(merged[0].savedAt).toBe(MAX_HISTORY + 5);
    });
  });

  describe('selectSnapshotsToPush', () => {
    const note = { ...createEmptyNote({ id: 'n1' }), history: [snap(30), snap(20), snap(10)] };

    it('기준 시각이 없으면 전체 스냅샷을 올린다', () => {
      expect(selectSnapshotsToPush(note, undefined).map((s) => s.savedAt)).toEqual([30, 20, 10]);
    });

    it('기준 시각(마지막 동기화된 updatedAt) 이후 스냅샷만 올린다 (같은 시각 포함)', () => {
      expect(selectSnapshotsToPush(note, 25).map((s) => s.savedAt)).toEqual([30]);
      expect(selectSnapshotsToPush(note, 20).map((s) => s.savedAt)).toEqual([30, 20]);
    });
  });

  describe('stripHistoryForCloud', () => {
    it('노트 본문 행에서는 history를 비운다 (원본은 변경하지 않음)', () => {
      const note = { ...createEmptyNote({ id: 'n1' }), history: [snap(1)] };
      expect(stripHistoryForCloud(note).history).toEqual([]);
      expect(note.history).toHaveLength(1);
    });
  });

  describe('snapshotToRow / snapshotFromRow', () => {
    it('스냅샷 ↔ 원격 행을 왕복 변환한다', () => {
      const row = snapshotToRow('u1', 'n1', snap(5));
      expect(row).toEqual({ user_id: 'u1', note_id: 'n1', saved_at: 5, snapshot: snap(5) });
      expect(snapshotFromRow({ note_id: 'n1', saved_at: 5, snapshot: { title: 't', content: 'c', tags: ['a'] } })).toEqual({
        title: 't',
        content: 'c',
        tags: ['a'],
        savedAt: 5,
      });
    });
  });

  describe('applyRemoteHistory', () => {
    it('원격 이력 행을 노트별로 합치고, 로컬에 없는 노트의 행은 무시한다', () => {
      const n1 = { ...createEmptyNote({ id: 'n1' }), history: [snap(1)] };
      const n2 = { ...createEmptyNote({ id: 'n2' }), history: [] };
      const rows = [
        { note_id: 'n1', saved_at: 2, snapshot: { title: 'r2', content: '', tags: [] } },
        { note_id: 'gone', saved_at: 9, snapshot: { title: 'x', content: '', tags: [] } },
      ];
      const res = applyRemoteHistory([n1, n2], rows);
      expect(res.changed).toBe(true);
      expect(res.notes[0].history.map((s) => s.savedAt)).toEqual([2, 1]);
      expect(res.notes[1]).toBe(n2); // 변경 없는 노트는 같은 객체 유지
    });

    it('새로 추가된 스냅샷이 없으면 changed=false', () => {
      const n1 = { ...createEmptyNote({ id: 'n1' }), history: [snap(1)] };
      const res = applyRemoteHistory([n1], [{ note_id: 'n1', saved_at: 1, snapshot: { title: '', content: '', tags: [] } }]);
      expect(res.changed).toBe(false);
      expect(res.notes[0]).toBe(n1);
    });
  });
});
