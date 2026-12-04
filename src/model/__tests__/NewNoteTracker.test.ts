import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createEmptyNote, Note, TreeNode } from '../Note';
import {
  SEEN_NOTES_STORAGE_KEY,
  MAX_SEEN_IDS,
  SeenNotesState,
  loadSeenState,
  saveSeenState,
  isNoteNew,
  markNoteSeen,
  markAllNotesSeen,
  countNewNotesByProject,
  countNewDescendants,
} from '../NewNoteTracker';

function makeNote(overrides: Partial<Note> = {}): Note {
  return createEmptyNote({
    id: 'n-default',
    title: '테스트 노트',
    projectId: 'proj-1',
    createdAt: 2000,
    updatedAt: 2000,
    ...overrides,
  });
}

describe('NewNoteTracker', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loadSeenState: 저장된 상태가 없으면 baselineAt을 초기화하고 localStorage에 저장한다', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });

    const state = loadSeenState(123456);
    expect(state).toEqual({ baselineAt: 123456, seenIds: {} });
    expect(JSON.parse(store.get(SEEN_NOTES_STORAGE_KEY) || '{}')).toEqual({
      baselineAt: 123456,
      seenIds: {},
    });
  });

  it('loadSeenState: 기존 상태가 있으면 그대로 복원하고 손상된 JSON이면 재초기화한다', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });

    saveSeenState({ baselineAt: 5000, seenIds: { n1: 5500 } });
    expect(loadSeenState(9999)).toEqual({ baselineAt: 5000, seenIds: { n1: 5500 } });

    store.set(SEEN_NOTES_STORAGE_KEY, '{invalid-json');
    expect(loadSeenState(7777)).toEqual({ baselineAt: 7777, seenIds: {} });
  });

  it('isNoteNew: systemGroupType이 있으면 false, createdAt/updatedAt > baselineAt 또는 updatedAt > seenAt일 때 true를 반환한다', () => {
    const state: SeenNotesState = {
      baselineAt: 1000,
      seenIds: { seen1: 1500, zeroTs: 0 },
    };

    expect(isNoteNew(makeNote({ id: 'old', createdAt: 900, updatedAt: 900 }), state)).toBe(false);
    expect(isNoteNew(makeNote({ id: 'eq', createdAt: 1000, updatedAt: 1000 }), state)).toBe(false);
    expect(isNoteNew(makeNote({ id: 'seen1', createdAt: 2000, updatedAt: 1500 }), state)).toBe(false);
    expect(isNoteNew(makeNote({ id: 'seen1', createdAt: 1200, updatedAt: 1400 }), state)).toBe(false);
    expect(
      isNoteNew(makeNote({ id: 'seen1', createdAt: 1200, updatedAt: 1501 }), state),
    ).toBe(true);
    expect(isNoteNew(makeNote({ id: 'zeroTs', createdAt: 2000, updatedAt: 0 }), state)).toBe(false);
    expect(isNoteNew(makeNote({ id: 'zeroTs', createdAt: 2000, updatedAt: 1 }), state)).toBe(true);
    expect(
      isNoteNew(makeNote({ id: 'sys', createdAt: 2000, updatedAt: 2000, systemGroupType: 'todo' }), state),
    ).toBe(false);
    expect(isNoteNew(makeNote({ id: 'fresh', createdAt: 1001, updatedAt: 1001 }), state)).toBe(true);
    expect(
      isNoteNew(makeNote({ id: 'old-updated', createdAt: 500, updatedAt: 1001 }), state),
    ).toBe(true);
  });

  it('markNoteSeen: seenIds에 기록하고 기존 값보다 큰 타임스탬프를 유지하며 500개를 초과하면 가장 오래된 항목부터 정리한다', () => {
    const initial: SeenNotesState = { baselineAt: 100, seenIds: {} };
    const s1 = markNoteSeen(initial, 'n1', 200);
    expect(s1.seenIds).toEqual({ n1: 200 });
    expect(initial.seenIds).toEqual({});

    const s2 = markNoteSeen(s1, 'n1', 150);
    expect(s2.seenIds).toEqual({ n1: 200 });

    const bigSeenIds: Record<string, number> = {};
    for (let i = 1; i <= MAX_SEEN_IDS; i += 1) {
      bigSeenIds[`old-${i}`] = i;
    }
    const fullState: SeenNotesState = { baselineAt: 100, seenIds: bigSeenIds };
    const pruned = markNoteSeen(fullState, 'newest', 9999);

    expect(Object.keys(pruned.seenIds)).toHaveLength(MAX_SEEN_IDS);
    expect(pruned.seenIds['old-1']).toBeUndefined();
    expect(pruned.seenIds['old-2']).toBe(2);
    expect(pruned.seenIds['newest']).toBe(9999);
  });

  it('markAllNotesSeen: baselineAt을 현재 시각으로 갱신하고 seenIds를 비운다', () => {
    const next = markAllNotesSeen(88888);
    expect(next).toEqual({ baselineAt: 88888, seenIds: {} });
  });

  it('countNewNotesByProject: 프로젝트별 신규 노트 수만 정확히 집계한다', () => {
    const state: SeenNotesState = { baselineAt: 1000, seenIds: { seenNote: 1500 } };
    const notes: Note[] = [
      makeNote({ id: 'a1', projectId: 'pA', createdAt: 1100, updatedAt: 1100 }),
      makeNote({ id: 'a2', projectId: 'pA', createdAt: 1200, updatedAt: 1200 }),
      makeNote({ id: 'seenNote', projectId: 'pA', createdAt: 1300, updatedAt: 1500 }),
      makeNote({ id: 'oldNote', projectId: 'pA', createdAt: 500, updatedAt: 500 }),
      makeNote({ id: 'b1', projectId: 'pB', createdAt: 1400, updatedAt: 1400 }),
      makeNote({ id: 'sys', projectId: 'pB', createdAt: 1500, updatedAt: 1500, systemGroupType: 'doing' }),
      makeNote({ id: 'def1', projectId: '', createdAt: 1600, updatedAt: 1600 }),
    ];

    const counts = countNewNotesByProject(notes, state);
    expect(counts.get('pA')).toBe(2);
    expect(counts.get('pB')).toBe(1);
    expect(counts.get('default')).toBe(1);
  });

  it('countNewDescendants: 노드 자신을 제외하고 모든 하위 자손의 신규 노트 수를 재귀 집계한다', () => {
    const state: SeenNotesState = { baselineAt: 1000, seenIds: { c2: 1500 } };
    const rootTree: TreeNode = {
      note: makeNote({ id: 'root', createdAt: 2000, updatedAt: 2000 }),
      children: [
        {
          note: makeNote({ id: 'c1', createdAt: 1100, updatedAt: 1100 }),
          children: [
            { note: makeNote({ id: 'gc1', createdAt: 1200, updatedAt: 1200 }), children: [] },
            { note: makeNote({ id: 'gc2', createdAt: 900, updatedAt: 900 }), children: [] },
          ],
        },
        {
          note: makeNote({ id: 'c2', createdAt: 1300, updatedAt: 1500 }), // seen
          children: [
            { note: makeNote({ id: 'gc3', createdAt: 1400, updatedAt: 1400 }), children: [] },
          ],
        },
      ],
    };

    // root(new이지만 자손만 카운트), c1(new) + gc1(new) + gc3(new) = 3
    expect(countNewDescendants(rootTree, state)).toBe(3);
  });
});
