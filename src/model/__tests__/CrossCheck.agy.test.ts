import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyNote, MAX_HISTORY, NoteSnapshot, Project } from '../Note';
import {
  FULL_RESYNC_INTERVAL_MS,
  SYNC_CURSOR_OVERLAP_MS,
  advanceSyncCursor,
  createMinGapGate,
  loadSyncCursor,
  planPull,
  saveSyncCursor,
} from '../SyncCursor';
import {
  RemoteNoteHistoryRow,
  applyRemoteHistory,
  mergeSnapshots,
  selectSnapshotsToPush,
  snapshotFromRow,
} from '../NoteHistorySync';

const { mockCreateClient } = vi.hoisted(() => {
  const mockCreateClient = vi.fn(() => ({
    from: vi.fn(),
    auth: {
      signInWithOAuth: vi.fn(),
      exchangeCodeForSession: vi.fn(),
      getSession: vi.fn(),
      getUser: vi.fn(),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  }));
  return { mockCreateClient };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: mockCreateClient,
}));

import {
  RemoteNoteRow,
  RemoteProjectRow,
  mergeNotesWithRemote,
  mergeProjectsWithRemote,
} from '../SupabaseService';

const snap = (savedAt: number, title = `v${savedAt}`, content = `c${savedAt}`): NoteSnapshot => ({
  title,
  content,
  tags: [],
  savedAt,
});

const makeProject = (id: string, updatedAt: number, name = `프로젝트 ${id}`): Project => ({
  id,
  name,
  icon: '📁',
  createdAt: 1000,
  updatedAt,
});

describe('CrossCheck — SyncCursor 경계 사례', () => {
  const NOW = 1_800_000_000_000;
  let lsStore: Map<string, string>;

  beforeEach(() => {
    lsStore = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsStore.set(k, v);
        },
        removeItem: (k: string) => {
          lsStore.delete(k);
        },
      },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('planPull — 커서 겹침 계산 및 전체 재동기화 주기 경계', () => {
    it('cursor가 overlapMs보다 작거나 같으면 since는 음수가 되지 않고 0으로 하한 고정된다', () => {
      expect(
        planPull({ cursor: 1000, lastFullAt: NOW - 1000 }, NOW, { hasLocalData: true }),
      ).toMatchObject({ since: 0 });
      expect(
        planPull({ cursor: SYNC_CURSOR_OVERLAP_MS, lastFullAt: NOW - 1000 }, NOW, { hasLocalData: true }),
      ).toMatchObject({ since: 0 });
      expect(
        planPull({ cursor: SYNC_CURSOR_OVERLAP_MS + 1, lastFullAt: NOW - 1000 }, NOW, { hasLocalData: true }),
      ).toMatchObject({ since: 1 });
    });

    it('overlapMs가 0이면 커서 값을 그대로 since로 사용한다', () => {
      expect(
        planPull({ cursor: 5000, lastFullAt: NOW - 1000 }, NOW, { hasLocalData: true, overlapMs: 0 }),
      ).toMatchObject({ since: 5000 });
      expect(
        planPull({ cursor: 0, lastFullAt: NOW - 1000 }, NOW, { hasLocalData: true, overlapMs: 0 }),
      ).toMatchObject({ since: 0 });
    });

    it('경과 시간이 fullResyncIntervalMs와 정확히 같으면 증분 pull을 유지하고, 1ms라도 초과하면 전체 pull을 한다', () => {
      const exactBoundary = { cursor: NOW - 1000, lastFullAt: NOW - FULL_RESYNC_INTERVAL_MS };
      expect(planPull(exactBoundary, NOW, { hasLocalData: true })).toMatchObject({
        since: NOW - 1000 - SYNC_CURSOR_OVERLAP_MS,
      });

      const overBoundary = { cursor: NOW - 1000, lastFullAt: NOW - FULL_RESYNC_INTERVAL_MS - 1 };
      expect(planPull(overBoundary, NOW, { hasLocalData: true })).toMatchObject({ since: null });
    });

    it('fullResyncIntervalMs가 0일 때도 > 0 경계에서만 전체 pull로 전환한다', () => {
      const sameTick = { cursor: 5000, lastFullAt: NOW };
      expect(
        planPull(sameTick, NOW, { hasLocalData: true, overlapMs: 1000, fullResyncIntervalMs: 0 }),
      ).toMatchObject({ since: 4000 });

      const oneMsLater = { cursor: 5000, lastFullAt: NOW - 1 };
      expect(
        planPull(oneMsLater, NOW, { hasLocalData: true, overlapMs: 1000, fullResyncIntervalMs: 0 }),
      ).toMatchObject({ since: null });
    });

    it('로컬 시계가 lastFullAt보다 뒤로 간 경우에도 전체 pull로 오작동하지 않고 증분 커서를 반환한다', () => {
      const futureLastFull = { cursor: NOW - 500, lastFullAt: NOW + 60_000 };
      expect(planPull(futureLastFull, NOW, { hasLocalData: true })).toMatchObject({
        since: NOW - 500 - SYNC_CURSOR_OVERLAP_MS,
      });
    });
  });

  describe('advanceSyncCursor — 빈 updatedAts 및 비정상 값 처리', () => {
    it('증분 pull에서 updatedAts가 비어 있으면 이전 cursor와 lastFullAt을 그대로 유지한다', () => {
      const prev = { cursor: 500, lastFullAt: 100 };
      expect(advanceSyncCursor(prev, { full: false, updatedAts: [], now: NOW })).toMatchObject({
        cursor: 500,
        lastFullAt: 100,
      });
      expect(advanceSyncCursor(null, { full: false, updatedAts: [], now: NOW })).toMatchObject({
        cursor: 0,
        lastFullAt: 0,
      });
    });

    it('전체 pull은 이전 커서보다 작은 updatedAts나 빈 배열이 오면 커서를 새로 계산(재설정)한다', () => {
      const prev = { cursor: 9999, lastFullAt: 100 };
      expect(advanceSyncCursor(prev, { full: true, updatedAts: [100, 250], now: NOW })).toMatchObject({
        cursor: 250,
        lastFullAt: NOW,
      });
      expect(advanceSyncCursor(prev, { full: true, updatedAts: [], now: NOW })).toMatchObject({
        cursor: 0,
        lastFullAt: NOW,
      });
    });

    it('NaN, Infinity, -Infinity, 음수 updatedAt 값은 무시하고 유한한 양수 최댓값만 반영한다', () => {
      const prev = { cursor: 50, lastFullAt: 10 };
      expect(
        advanceSyncCursor(prev, {
          full: false,
          updatedAts: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -100, 75],
          now: NOW,
        }),
      ).toMatchObject({ cursor: 75, lastFullAt: 10 });

      expect(
        advanceSyncCursor(null, {
          full: true,
          updatedAts: [Number.NaN, Number.POSITIVE_INFINITY, -50],
          now: NOW,
        }),
      ).toMatchObject({ cursor: 0, lastFullAt: NOW });
    });
  });

  describe('loadSyncCursor / saveSyncCursor — 저장소 직렬화 및 예외 방어', () => {
    it('scope별로 커서를 독립적으로 저장하고 복원한다', () => {
      saveSyncCursor('notes:u1', { cursor: 100, lastFullAt: 200 });
      saveSyncCursor('history:u1', { cursor: 300, lastFullAt: 400 });

      expect(loadSyncCursor('notes:u1')).toMatchObject({ cursor: 100, lastFullAt: 200 });
      expect(loadSyncCursor('history:u1')).toMatchObject({ cursor: 300, lastFullAt: 400 });
      expect(loadSyncCursor('notes:u2')).toBeNull();
    });

    it('손상된 JSON이거나 필드 타입이 숫자가 아니면 null을 반환한다', () => {
      lsStore.set('bullsnote.syncCursor.bad-json', '{not-json');
      lsStore.set('bullsnote.syncCursor.bad-type', JSON.stringify({ cursor: '100', lastFullAt: 200 }));
      lsStore.set('bullsnote.syncCursor.missing-field', JSON.stringify({ cursor: 100 }));

      expect(loadSyncCursor('bad-json')).toBeNull();
      expect(loadSyncCursor('bad-type')).toBeNull();
      expect(loadSyncCursor('missing-field')).toBeNull();
    });

    it('localStorage 접근 중 예외가 발생해도 안전하게 무시한다', () => {
      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          getItem: () => {
            throw new Error('storage blocked');
          },
          setItem: () => {
            throw new Error('quota exceeded');
          },
        },
        configurable: true,
      });

      expect(() => saveSyncCursor('notes:u1', { cursor: 1, lastFullAt: 2 })).not.toThrow();
      expect(loadSyncCursor('notes:u1')).toBeNull();
    });
  });

  describe('createMinGapGate — 경계 간격 및 거부 호출 비갱신', () => {
    it('거부된 호출은 마지막 통과 시각을 갱신하지 않으며, 정확히 minGapMs 경과 시 통과한다', () => {
      const gate = createMinGapGate(100);
      expect(gate.tryPass(1000)).toBe(true);
      expect(gate.tryPass(1050)).toBe(false);
      expect(gate.tryPass(1099)).toBe(false);
      expect(gate.tryPass(1100)).toBe(true);
      expect(gate.tryPass(1199)).toBe(false);
      expect(gate.tryPass(1200)).toBe(true);
    });

    it('minGapMs가 0이면 동일 타임스탬프 연속 호출도 모두 통과한다', () => {
      const gate = createMinGapGate(0);
      expect(gate.tryPass(1000)).toBe(true);
      expect(gate.tryPass(1000)).toBe(true);
    });
  });
});

describe('CrossCheck — NoteHistorySync 경계 사례', () => {
  describe('mergeSnapshots — 중복 우선순위·최대 개수·손상 요소 방어', () => {
    it('primary/secondary 각 목록 내부 및 교차 중복 savedAt은 먼저 등장한 항목을 우선 유지한다', () => {
      const merged = mergeSnapshots(
        [snap(20, 'p-first'), snap(20, 'p-dup'), snap(10, 'p-old')],
        [snap(30, 's-first'), snap(30, 's-dup'), snap(20, 's-dup')],
      );
      expect(merged.map((s) => s.savedAt)).toEqual([30, 20, 10]);
      expect(merged.map((s) => s.title)).toEqual(['s-first', 'p-first', 'p-old']);
    });

    it('primary가 오래되고 secondary가 최신이어도 전체를 최신순으로 정렬한 뒤 max개로 자른다', () => {
      const merged = mergeSnapshots(
        [snap(1), snap(2), snap(3)],
        [snap(10), snap(20), snap(30)],
        2,
      );
      expect(merged.map((s) => s.savedAt)).toEqual([30, 20]);
      expect(mergeSnapshots([snap(1), snap(2)], [snap(3)], 0)).toEqual([]);
      expect(mergeSnapshots([], [])).toEqual([]);
    });

    it('primary와 secondary 합산이 MAX_HISTORY를 초과하면 교차 중복 제거 후 최신 MAX_HISTORY개만 남긴다', () => {
      const primary = Array.from({ length: 20 }, (_, i) => snap((i + 1) * 2, `p-${i}`));
      const secondary = Array.from({ length: 25 }, (_, i) => snap((i + 1) * 2 + 1, `s-${i}`));
      // 중복 추가
      secondary.push(snap(40, 's-dup-40'));

      const merged = mergeSnapshots(primary, secondary);
      expect(merged).toHaveLength(MAX_HISTORY);
      expect(merged[0].savedAt).toBe(51);
      expect(merged[merged.length - 1].savedAt).toBe(17);
      expect(merged.find((s) => s.savedAt === 40)?.title).toBe('p-19');
    });

    it('null이나 savedAt이 숫자가 아닌 손상 스냅샷 항목은 건너뛰고 정상 항목만 합친다', () => {
      const dirtyPrimary = [
        null,
        undefined,
        { title: 'bad', content: '', tags: [], savedAt: '999' },
        snap(10, 'ok-p'),
      ] as unknown as NoteSnapshot[];
      const dirtySecondary = [
        { title: 'bad2', content: '', tags: [] },
        snap(20, 'ok-s'),
      ] as unknown as NoteSnapshot[];

      const merged = mergeSnapshots(dirtyPrimary, dirtySecondary);
      expect(merged.map((s) => s.savedAt)).toEqual([20, 10]);
      expect(merged.map((s) => s.title)).toEqual(['ok-s', 'ok-p']);
    });
  });

  describe('selectSnapshotsToPush — 경계 시각 및 비정상 이력 방어', () => {
    it('baselineUpdatedAt과 정확히 같은 savedAt도 포함한다(같은 밀리초 스냅샷 누락 방지)', () => {
      const note = createEmptyNote({
        id: 'n1',
        history: [snap(21), snap(20), snap(19)],
      });
      expect(selectSnapshotsToPush(note, 20).map((s) => s.savedAt)).toEqual([21, 20]);
    });

    it('baselineUpdatedAt이 0이면 savedAt >= 0인 스냅샷을 모두 반환한다', () => {
      const note = createEmptyNote({
        id: 'n1',
        history: [snap(1), snap(0)],
      });
      expect(selectSnapshotsToPush(note, 0).map((s) => s.savedAt)).toEqual([1, 0]);
    });

    it('history가 비어 있거나 배열이 아니면 빈 배열을 반환한다', () => {
      const emptyNote = createEmptyNote({ id: 'n1', history: [] });
      const brokenNote = {
        ...createEmptyNote({ id: 'n2' }),
        history: null as unknown as NoteSnapshot[],
      };
      expect(selectSnapshotsToPush(emptyNote, undefined)).toEqual([]);
      expect(selectSnapshotsToPush(brokenNote, undefined)).toEqual([]);
      expect(selectSnapshotsToPush(brokenNote, 10)).toEqual([]);
    });
  });

  describe('snapshotFromRow — 결측/비정상 필드 정규화', () => {
    it('snapshot이 null이거나 필드 타입이 잘못되어도 기본값으로 정규화하고 문자열 saved_at을 숫자로 변환한다', () => {
      expect(snapshotFromRow({ note_id: 'n1', saved_at: 123, snapshot: null })).toEqual({
        title: '',
        content: '',
        tags: [],
        savedAt: 123,
      });

      const malformed: RemoteNoteHistoryRow = {
        note_id: 'n1',
        saved_at: '1700000000000' as unknown as number,
        snapshot: {
          title: 123 as unknown as string,
          content: null as unknown as string,
          tags: 'tag-string' as unknown as string[],
        },
      };
      expect(snapshotFromRow(malformed)).toEqual({
        title: '',
        content: '',
        tags: [],
        savedAt: 1700000000000,
      });
    });
  });

  describe('applyRemoteHistory — 빈 입력·참조 보존·부분 신규·최대 개수 절단', () => {
    it('rows가 비어 있거나 로컬에 없는/무효한 행만 있으면 changed=false이고 원본 배열 참조를 그대로 반환한다', () => {
      const notes = [createEmptyNote({ id: 'n1', history: [snap(1)] })];

      const emptyRes = applyRemoteHistory(notes, []);
      expect(emptyRes.changed).toBe(false);
      expect(emptyRes.notes).toBe(notes);

      const ignoredRows = [
        { note_id: 'unknown', saved_at: 2, snapshot: { title: 'x', content: '', tags: [] } },
        null,
        { note_id: 123, saved_at: 3, snapshot: null },
      ] as unknown as RemoteNoteHistoryRow[];
      const ignoredRes = applyRemoteHistory(notes, ignoredRows);
      expect(ignoredRes.changed).toBe(false);
      expect(ignoredRes.notes).toBe(notes);
    });

    it('한 노트에 중복 savedAt과 신규 savedAt이 함께 오면 로컬 스냅샷을 우선 보존하면서 신규분만 합친다', () => {
      const n1 = createEmptyNote({ id: 'n1', history: [snap(10, 'local-10')] });
      const res = applyRemoteHistory([n1], [
        { note_id: 'n1', saved_at: 10, snapshot: { title: 'remote-10', content: 'r', tags: [] } },
        { note_id: 'n1', saved_at: 20, snapshot: { title: 'remote-20', content: 'r2', tags: ['t'] } },
      ]);
      expect(res.changed).toBe(true);
      expect(res.notes[0].history.map((s) => s.savedAt)).toEqual([20, 10]);
      expect(res.notes[0].history.find((s) => s.savedAt === 10)?.title).toBe('local-10');
      expect(res.notes[0].history.find((s) => s.savedAt === 20)?.tags).toEqual(['t']);
    });

    it('이미 MAX_HISTORY개가 찬 노트에 더 최신 원격 스냅샷이 합쳐지면 최신 MAX_HISTORY개만 유지한다', () => {
      const fullLocal = Array.from({ length: MAX_HISTORY }, (_, i) => snap(MAX_HISTORY - i, `local-${MAX_HISTORY - i}`));
      const n1 = createEmptyNote({ id: 'n1', history: fullLocal });

      const res = applyRemoteHistory([n1], [
        { note_id: 'n1', saved_at: MAX_HISTORY + 1, snapshot: { title: 'remote-new-1', content: '', tags: [] } },
        { note_id: 'n1', saved_at: MAX_HISTORY + 2, snapshot: { title: 'remote-new-2', content: '', tags: [] } },
      ]);

      expect(res.changed).toBe(true);
      expect(res.notes[0].history).toHaveLength(MAX_HISTORY);
      expect(res.notes[0].history[0].savedAt).toBe(MAX_HISTORY + 2);
      expect(res.notes[0].history[MAX_HISTORY - 1].savedAt).toBe(3);
    });
  });
});

describe('CrossCheck — SupabaseService 병합 경계 사례', () => {
  describe('mergeNotesWithRemote — partialSince 경계값', () => {
    it('원격 응답에 없는 로컬 노트는 updatedAt === partialSince일 때 업로드하지 않고, > partialSince일 때만 업로드한다', () => {
      const before = createEmptyNote({ id: 'before', title: '이전', updatedAt: 4999 });
      const exact = createEmptyNote({ id: 'exact', title: '경계', updatedAt: 5000 });
      const after = createEmptyNote({ id: 'after', title: '이후', updatedAt: 5001 });

      const res = mergeNotesWithRemote([before, exact, after], [], { partialSince: 5000 });

      expect(res.notes.map((n) => n.id)).toEqual(['before', 'exact', 'after']);
      expect(res.toPush.map((n) => n.id)).toEqual(['after']);
    });

    it('partialSince가 0이면 updatedAt === 0인 로컬 노트는 제외하고 > 0인 노트만 업로드하며, null이면 전체를 업로드한다', () => {
      const zero = createEmptyNote({ id: 'z', title: '영', updatedAt: 0 });
      const one = createEmptyNote({ id: 'o', title: '일', updatedAt: 1 });

      const resZero = mergeNotesWithRemote([zero, one], [], { partialSince: 0 });
      expect(resZero.toPush.map((n) => n.id)).toEqual(['o']);

      const resNull = mergeNotesWithRemote([zero, one], [], { partialSince: null });
      expect(resNull.toPush.map((n) => n.id)).toEqual(['z', 'o']);
    });

    it('partialSince보다 오래된 로컬 노트라도 원격에 더 오래된 행이 함께 응답되면 LWW로 이겨 toPush에 포함된다', () => {
      const local = createEmptyNote({ id: 'n1', title: '로컬 우세', updatedAt: 3000 });
      const remote: RemoteNoteRow = {
        id: 'n1',
        data: createEmptyNote({ id: 'n1', title: '원격 구버전', updatedAt: 2000 }),
        updated_at: 2000,
        deleted: false,
      };

      const res = mergeNotesWithRemote([local], [remote], { partialSince: 5000 });
      expect(res.notes[0].title).toBe('로컬 우세');
      expect(res.toPush.map((n) => n.id)).toEqual(['n1']);
    });
  });

  describe('mergeNotesWithRemote — 원격 툼스톤과 partialSince', () => {
    it('partialSince 증분 병합에서 원격 툼스톤이 더 최신이면 삭제하고, 로컬이 같거나 최신이면 복원·업로드한다', () => {
      const deletedByRemote = createEmptyNote({ id: 'del', title: '삭제 대상', updatedAt: 4000 });
      const equalTimestamp = createEmptyNote({ id: 'tie', title: '동일 시각', updatedAt: 6000 });
      const restoredByLocal = createEmptyNote({ id: 'restore', title: '로컬 복원', updatedAt: 7000 });

      const remoteRows: RemoteNoteRow[] = [
        { id: 'del', data: deletedByRemote, updated_at: 6000, deleted: true },
        { id: 'tie', data: equalTimestamp, updated_at: 6000, deleted: true },
        { id: 'restore', data: restoredByLocal, updated_at: 6000, deleted: true },
        {
          id: 'remote-only-deleted',
          data: createEmptyNote({ id: 'remote-only-deleted', title: '로컬 미존재 삭제', updatedAt: 6500 }),
          updated_at: 6500,
          deleted: true,
        },
      ];

      const res = mergeNotesWithRemote([deletedByRemote, equalTimestamp, restoredByLocal], remoteRows, {
        partialSince: 5000,
      });

      expect(res.notes.map((n) => n.id)).toEqual(['tie', 'restore']);
      expect(res.toPush.map((n) => n.id)).toEqual(['tie', 'restore']);
    });
  });

  describe('mergeNotesWithRemote — 중복 원격 행 및 동률 updatedAt', () => {
    it('동일 id에 같은 updated_at의 일반 행과 툼스톤이 중복 수신되면 순서와 무관하게 툼스톤이 우선한다', () => {
      const localA = createEmptyNote({ id: 'a', title: '로컬A', updatedAt: 1000 });
      const localB = createEmptyNote({ id: 'b', title: '로컬B', updatedAt: 1000 });

      const remoteRows: RemoteNoteRow[] = [
        // 일반 행 -> 툼스톤 순서
        { id: 'a', data: createEmptyNote({ id: 'a', title: '원격A', updatedAt: 2000 }), updated_at: 2000, deleted: false },
        { id: 'a', data: createEmptyNote({ id: 'a', title: '원격A', updatedAt: 2000 }), updated_at: 2000, deleted: true },
        // 툼스톤 -> 일반 행 순서
        { id: 'b', data: createEmptyNote({ id: 'b', title: '원격B', updatedAt: 2000 }), updated_at: 2000, deleted: true },
        { id: 'b', data: createEmptyNote({ id: 'b', title: '원격B', updatedAt: 2000 }), updated_at: 2000, deleted: false },
      ];

      const res = mergeNotesWithRemote([localA, localB], remoteRows);
      expect(res.notes).toEqual([]);
      expect(res.toPush).toEqual([]);
    });

    it('동일 id의 중복 원격 행이 서로 다른 updated_at을 가지면 순서와 무관하게 더 최신 행을 채택한다', () => {
      const local = createEmptyNote({ id: 'n1', title: '로컬', updatedAt: 1000 });
      const remoteRows: RemoteNoteRow[] = [
        { id: 'n1', data: createEmptyNote({ id: 'n1', title: '최신 원격', updatedAt: 3000 }), updated_at: 3000, deleted: false },
        { id: 'n1', data: createEmptyNote({ id: 'n1', title: '구 원격', updatedAt: 2000 }), updated_at: 2000, deleted: false },
      ];

      const res = mergeNotesWithRemote([local], remoteRows);
      expect(res.notes[0].title).toBe('최신 원격');
      expect(res.notes[0].updatedAt).toBe(3000);
    });

    it('deleted=false이고 로컬과 원격의 updatedAt이 같으면 로컬 항목을 유지하고 toPush에는 넣지 않는다', () => {
      const local = createEmptyNote({ id: 'n1', title: '로컬 동률', updatedAt: 2000 });
      const remote: RemoteNoteRow = {
        id: 'n1',
        data: createEmptyNote({ id: 'n1', title: '원격 동률', updatedAt: 2000 }),
        updated_at: 2000,
        deleted: false,
      };

      const res = mergeNotesWithRemote([local], [remote]);
      expect(res.notes[0].title).toBe('로컬 동률');
      expect(res.toPush).toEqual([]);
    });
  });

  describe('mergeNotesWithRemote — 원격 노트가 이겼을 때 로컬 이력 보존', () => {
    it('원격 노트 data.history가 비어 있어도(분리 동기화 행) 로컬 이력을 모두 보존하고 원격 본문과 updated_at을 반영한다', () => {
      const local = createEmptyNote({
        id: 'n1',
        title: '로컬 구제목',
        content: '로컬 구본문',
        updatedAt: 1000,
        history: [snap(900, 'h900'), snap(800, 'h800')],
      });
      const remote: RemoteNoteRow = {
        id: 'n1',
        data: createEmptyNote({
          id: 'stale-inner-id',
          title: '원격 신제목',
          content: '원격 신본문',
          updatedAt: 1500,
          history: [],
        }),
        updated_at: 2000,
        deleted: false,
      };

      const res = mergeNotesWithRemote([local], [remote], { partialSince: 500 });
      expect(res.notes).toHaveLength(1);
      expect(res.notes[0].id).toBe('n1');
      expect(res.notes[0].title).toBe('원격 신제목');
      expect(res.notes[0].content).toBe('원격 신본문');
      expect(res.notes[0].updatedAt).toBe(2000);
      expect(res.notes[0].history.map((s) => s.savedAt)).toEqual([900, 800]);
      expect(res.toPush).toEqual([]);
    });

    it('원격 노트가 이겼을 때 로컬과 원격 이력의 동일 savedAt은 로컬이 우선하고 MAX_HISTORY개로 제한된다', () => {
      const localHistory = Array.from({ length: 20 }, (_, i) => snap(1000 + i, `local-${1000 + i}`));
      const remoteHistory = [
        snap(1019, 'remote-dup-1019'),
        ...Array.from({ length: 20 }, (_, i) => snap(2000 + i, `remote-${2000 + i}`)),
      ];

      const local = createEmptyNote({
        id: 'n1',
        title: '로컬',
        updatedAt: 1000,
        history: localHistory,
      });
      const remote: RemoteNoteRow = {
        id: 'n1',
        data: createEmptyNote({
          id: 'n1',
          title: '원격',
          updatedAt: 3000,
          history: remoteHistory,
        }),
        updated_at: 3000,
        deleted: false,
      };

      const res = mergeNotesWithRemote([local], [remote]);
      const mergedHistory = res.notes[0].history;
      expect(res.notes[0].title).toBe('원격');
      expect(mergedHistory).toHaveLength(MAX_HISTORY);
      expect(mergedHistory[0].savedAt).toBe(2019);
      expect(mergedHistory.find((s) => s.savedAt === 1019)?.title).toBe('local-1019');
      expect(mergedHistory[MAX_HISTORY - 1].savedAt).toBe(1010);
    });
  });

  describe('mergeProjectsWithRemote — partialSince·툼스톤·중복 행 경계 사례', () => {
    it('partialSince 경계에서 updatedAt === partialSince는 업로드하지 않고 > partialSince만 업로드하며, null이면 전체 업로드한다', () => {
      const pEq = makeProject('p-eq', 5000);
      const pAfter = makeProject('p-after', 5001);

      const partial = mergeProjectsWithRemote([pEq, pAfter], [], { partialSince: 5000 });
      expect(partial.projects.map((p) => p.id)).toEqual(['p-eq', 'p-after']);
      expect(partial.toPush.map((p) => p.id)).toEqual(['p-after']);

      const full = mergeProjectsWithRemote([pEq, pAfter], [], { partialSince: null });
      expect(full.toPush.map((p) => p.id)).toEqual(['p-eq', 'p-after']);
    });

    it('partialSince 증분 병합에서 원격 프로젝트 툼스톤을 정확히 반영하고 로컬 미존재 툼스톤은 무시한다', () => {
      const pDel = makeProject('p-del', 4000);
      const pTie = makeProject('p-tie', 6000);
      const pKeep = makeProject('p-keep', 7000);

      const remoteRows: RemoteProjectRow[] = [
        { id: 'p-del', data: pDel, updated_at: 6000, deleted: true },
        { id: 'p-tie', data: pTie, updated_at: 6000, deleted: true },
        { id: 'p-keep', data: pKeep, updated_at: 6000, deleted: true },
        { id: 'p-ghost', data: makeProject('p-ghost', 6500), updated_at: 6500, deleted: true },
      ];

      const res = mergeProjectsWithRemote([pDel, pTie, pKeep], remoteRows, { partialSince: 5000 });
      expect(res.projects.map((p) => p.id)).toEqual(['p-tie', 'p-keep']);
      expect(res.toPush.map((p) => p.id)).toEqual(['p-tie', 'p-keep']);
    });

    it('동일 id·동일 updated_at 중복 프로젝트 행에서는 툼스톤이 우선하고, deleted=false 동률이면 로컬을 유지하며 재업로드하지 않는다', () => {
      const pDeleted = makeProject('p1', 1000, '삭제될 폴더');
      const pSame = makeProject('p2', 2000, '로컬 동률 폴더');

      const remoteRows: RemoteProjectRow[] = [
        { id: 'p1', data: makeProject('p1', 2000, '살아있는 행'), updated_at: 2000, deleted: false },
        { id: 'p1', data: makeProject('p1', 2000, '툼스톤'), updated_at: 2000, deleted: true },
        { id: 'p2', data: makeProject('p2', 2000, '원격 동률 폴더'), updated_at: 2000, deleted: false },
      ];

      const res = mergeProjectsWithRemote([pDeleted, pSame], remoteRows);
      expect(res.projects.map((p) => p.id)).toEqual(['p2']);
      expect(res.projects[0].name).toBe('로컬 동률 폴더');
      expect(res.toPush).toEqual([]);
    });
  });
});
