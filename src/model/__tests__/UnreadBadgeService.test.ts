import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  UNREAD_BADGE_STORAGE_KEY,
  createEmptyUnreadBadgeState,
  loadUnreadBadgeState,
  saveUnreadBadgeState,
  reconcileUnreadBadgeState,
  markNoteAsReadInState,
  markTaskAsReadInState,
  markAllAsReadInState,
  syncAppBadge,
} from '../UnreadBadgeService';

describe('UnreadBadgeService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('최초 실행 시 기존 노트와 할일을 모두 baseline(읽음)으로 등록해 NEW가 한꺼번에 뜨지 않게 한다', () => {
    const empty = createEmptyUnreadBadgeState();
    const next = reconcileUnreadBadgeState(empty, ['n1', 'n2'], ['t1', 't2']);

    expect(next.initialized).toBe(true);
    expect(next.knownNoteIds).toEqual(['n1', 'n2']);
    expect(next.knownTaskIds).toEqual(['t1', 't2']);
    expect(next.unreadNoteIds).toEqual([]);
    expect(next.unreadTaskIds).toEqual([]);
  });

  it('baseline 이후 새로 유입된 노트/할일은 미확인으로 감지하고, 현재 열람 중인(activeNoteId) 노트는 즉시 읽음 처리한다', () => {
    const baseline = reconcileUnreadBadgeState(
      createEmptyUnreadBadgeState(),
      ['n1'],
      ['t1'],
    );

    const next = reconcileUnreadBadgeState(
      baseline,
      ['n1', 'n2', 'n3'],
      ['t1', 't2'],
      { activeNoteId: 'n3' },
    );

    expect(next.unreadNoteIds).toEqual(['n2']);
    expect(next.unreadTaskIds).toEqual(['t2']);
    expect(next.knownNoteIds).toEqual(['n1', 'n2', 'n3']);
    expect(next.knownTaskIds).toEqual(['t1', 't2']);
  });

  it('삭제된 노트/할일은 미확인 및 known 목록에서 자동 정리된다', () => {
    const s1 = reconcileUnreadBadgeState(
      createEmptyUnreadBadgeState(),
      ['n1'],
      ['t1'],
    );
    const s2 = reconcileUnreadBadgeState(s1, ['n1', 'n2'], ['t1', 't2']);
    expect(s2.unreadNoteIds).toEqual(['n2']);
    expect(s2.unreadTaskIds).toEqual(['t2']);

    const s3 = reconcileUnreadBadgeState(s2, ['n1'], ['t1']);
    expect(s3.unreadNoteIds).toEqual([]);
    expect(s3.unreadTaskIds).toEqual([]);
    expect(s3.knownNoteIds).toEqual(['n1']);
    expect(s3.knownTaskIds).toEqual(['t1']);
  });

  it('개별 읽음 및 모두 읽음 처리가 정확히 동작한다', () => {
    const s1 = reconcileUnreadBadgeState(
      createEmptyUnreadBadgeState(),
      ['n1'],
      ['t1'],
    );
    const s2 = reconcileUnreadBadgeState(s1, ['n1', 'n2', 'n3'], ['t1', 't2', 't3']);

    const afterNoteRead = markNoteAsReadInState(s2, 'n2');
    expect(afterNoteRead.unreadNoteIds).toEqual(['n3']);

    const afterTaskRead = markTaskAsReadInState(afterNoteRead, 't2');
    expect(afterTaskRead.unreadTaskIds).toEqual(['t3']);

    const afterAllRead = markAllAsReadInState(afterTaskRead);
    expect(afterAllRead.unreadNoteIds).toEqual([]);
    expect(afterAllRead.unreadTaskIds).toEqual([]);
  });

  it('localStorage 저장/불러오기 및 손상된 JSON 복구가 안전하게 동작한다', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });

    store.set(UNREAD_BADGE_STORAGE_KEY, '{broken-json');
    expect(loadUnreadBadgeState().initialized).toBe(false);

    const state = reconcileUnreadBadgeState(createEmptyUnreadBadgeState(), ['n1'], ['t1']);
    saveUnreadBadgeState(state);
    const loaded = loadUnreadBadgeState();
    expect(loaded.initialized).toBe(true);
    expect(loaded.knownNoteIds).toEqual(['n1']);
    expect(loaded.knownTaskIds).toEqual(['t1']);
  });

  it('syncAppBadge는 PWA Badging API, Electron IPC, document.title을 함께 동기화한다', () => {
    const setAppBadge = vi.fn().mockResolvedValue(undefined);
    const clearAppBadge = vi.fn().mockResolvedValue(undefined);
    const setCount = vi.fn().mockResolvedValue(true);
    const doc = { title: 'BullsNote v2.0.13' };

    vi.stubGlobal('navigator', { setAppBadge, clearAppBadge });
    vi.stubGlobal('window', { bullsNote: { badge: { setCount } } });
    vi.stubGlobal('document', doc);

    syncAppBadge(5);
    expect(setAppBadge).toHaveBeenCalledWith(5);
    expect(setCount).toHaveBeenCalledWith(5);
    expect(doc.title).toBe('(5) BullsNote v2.0.13');

    syncAppBadge(0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
    expect(setCount).toHaveBeenCalledWith(0);
    expect(doc.title).toBe('BullsNote v2.0.13');
  });

  it('Badging API와 window.bullsNote가 없는 브라우저 환경에서도 에러 없이 무시한다', () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', undefined);

    expect(() => syncAppBadge(3)).not.toThrow();
    expect(() => syncAppBadge(0)).not.toThrow();
  });
});
