import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyNote } from '../Note';

const { mockUpsert, mockFrom, mockCreateClient } = vi.hoisted(() => {
  const mockUpsert = vi.fn();
  const mockFrom = vi.fn(() => ({ upsert: mockUpsert }));
  const mockCreateClient = vi.fn(() => ({
    from: mockFrom,
    auth: {
      getSession: vi.fn(),
      getUser: vi.fn(),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  }));
  return { mockUpsert, mockFrom, mockCreateClient };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: mockCreateClient,
}));

import {
  LAST_SYNCED_USER_STORAGE_KEY,
  deleteWithRetryQueue,
  fetchAllPages,
  flushPendingDeletes,
  getLastSyncedUserId,
  getPendingDeletes,
  isAccountSwitch,
  getLoggedOutAt,
  maskPendingDeletedRows,
  mergeNotesWithRemote,
  pickItemsCreatedAfter,
  saveAccountSwitchBackup,
  setLoggedOutAt,
  softDeleteNotes,
  upsertNotes,
  saveSupabaseConfig,
  setLastSyncedUserId,
  settingsUpdatedAtStorageKey,
} from '../SupabaseService';

describe('Supabase 동기화 안정성', () => {
  let lsStore: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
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
    saveSupabaseConfig('https://test-proj.supabase.co', 'test-anon-key');
  });

  describe('fetchAllPages (1000행 제한 대응)', () => {
    it('페이지가 가득 차 있으면 다음 페이지를 계속 요청하고 모두 합친다', async () => {
      const total = Array.from({ length: 1203 }, (_, i) => ({ id: `n${i}` }));
      const calls: Array<[number, number]> = [];
      const rows = await fetchAllPages(async (from, to) => {
        calls.push([from, to]);
        return { data: total.slice(from, to + 1), error: null };
      }, 500);
      expect(rows).toHaveLength(1203);
      expect(calls).toEqual([
        [0, 499],
        [500, 999],
        [1000, 1499],
      ]);
    });

    it('정확히 pageSize 배수면 빈 페이지를 한 번 더 확인하고 끝낸다', async () => {
      const total = Array.from({ length: 4 }, (_, i) => ({ id: `n${i}` }));
      const fetchPage = vi.fn(async (from: number, to: number) => ({
        data: total.slice(from, to + 1),
        error: null,
      }));
      const rows = await fetchAllPages(fetchPage, 2);
      expect(rows).toHaveLength(4);
      expect(fetchPage).toHaveBeenCalledTimes(3);
    });

    it('어느 페이지든 에러가 나면 예외를 던져 부분 데이터로 병합하지 않는다', async () => {
      await expect(
        fetchAllPages(async (from) => {
          if (from === 0) return { data: [{ id: 'a' }, { id: 'b' }], error: null };
          return { data: null, error: { message: 'Failed to fetch' } };
        }, 2),
      ).rejects.toThrow(/네트워크/);
    });
  });

  describe('삭제 대기열 (오프라인 삭제 후 부활 방지)', () => {
    it('소프트 삭제가 실패하면 대기열에 남는다', async () => {
      mockUpsert.mockResolvedValue({ error: { message: 'Failed to fetch' } });
      await expect(deleteWithRetryQueue('u1', 'notes', ['n1', 'n2'])).rejects.toThrow();
      expect(getPendingDeletes('u1')).toEqual({ notes: ['n1', 'n2'], projects: [] });
    });

    it('소프트 삭제가 성공하면 대기열에서 빠진다', async () => {
      mockUpsert.mockResolvedValue({ error: null });
      await deleteWithRetryQueue('u1', 'projects', ['p1']);
      expect(mockFrom).toHaveBeenCalledWith('bullsnote_projects');
      expect(getPendingDeletes('u1')).toEqual({ notes: [], projects: [] });
    });

    it('flushPendingDeletes는 남아 있던 삭제를 재시도하고 성공 시 비운다', async () => {
      mockUpsert.mockResolvedValueOnce({ error: { message: 'Failed to fetch' } });
      await expect(deleteWithRetryQueue('u1', 'notes', ['n1'])).rejects.toThrow();

      mockUpsert.mockResolvedValue({ error: null });
      await flushPendingDeletes('u1');
      expect(getPendingDeletes('u1').notes).toEqual([]);
      const rows = mockUpsert.mock.calls[mockUpsert.mock.calls.length - 1]?.[0] as Array<{ id: string; deleted: boolean }>;
      expect(rows).toEqual([expect.objectContaining({ id: 'n1', deleted: true })]);
    });

    it('대기열은 사용자별로 분리된다', async () => {
      mockUpsert.mockResolvedValue({ error: { message: 'Failed to fetch' } });
      await expect(deleteWithRetryQueue('u1', 'notes', ['n1'])).rejects.toThrow();
      expect(getPendingDeletes('u2')).toEqual({ notes: [], projects: [] });
    });

    it('삭제 대기 중인 원격 행은 병합 시 로컬로 되살아나지 않는다', () => {
      const remoteRows = [
        {
          id: 'zombie',
          data: { ...createEmptyNote({ id: 'zombie', title: '지운 노트' }), updatedAt: 1000 },
          updated_at: 1000,
          deleted: false,
        },
        {
          id: 'alive',
          data: { ...createEmptyNote({ id: 'alive', title: '살아있는 노트' }), updatedAt: 1000 },
          updated_at: 1000,
          deleted: false,
        },
      ];
      // 로컬에서는 zombie를 이미 지웠고, 서버 반영은 실패해 대기열에 있는 상황
      const masked = maskPendingDeletedRows(remoteRows, ['zombie']);
      const res = mergeNotesWithRemote([], masked);
      expect(res.notes.map((n) => n.id)).toEqual(['alive']);

      // 대기열이 없으면(기존 동작) 되살아난다는 것을 대조로 확인
      const unmasked = mergeNotesWithRemote([], remoteRows);
      expect(unmasked.notes.map((n) => n.id).sort()).toEqual(['alive', 'zombie']);
    });
  });

  describe('계정 전환 감지', () => {
    it('한 번도 동기화하지 않은 기기(게스트 → 첫 로그인)는 계정 전환이 아니다', () => {
      expect(isAccountSwitch('u1', null)).toBe(false);
    });

    it('같은 계정 재로그인은 계정 전환이 아니다', () => {
      expect(isAccountSwitch('u1', 'u1')).toBe(false);
    });

    it('다른 계정으로 로그인하면 계정 전환으로 판단한다', () => {
      expect(isAccountSwitch('u2', 'u1')).toBe(true);
    });

    it('마지막 동기화 사용자 ID를 저장·조회한다', () => {
      expect(getLastSyncedUserId()).toBeNull();
      setLastSyncedUserId('u1');
      expect(lsStore.get(LAST_SYNCED_USER_STORAGE_KEY)).toBe('u1');
      expect(getLastSyncedUserId()).toBe('u1');
    });

    it('설정 동기화 기준 시각 키는 사용자별로 다르다', () => {
      expect(settingsUpdatedAtStorageKey('u1')).not.toBe(settingsUpdatedAtStorageKey('u2'));
    });
  });

  describe('교차 검토 반영', () => {
    const remote = (id: string, updated_at: number, deleted: boolean) => ({
      id,
      data: { ...createEmptyNote({ id, title: id }), updatedAt: updated_at },
      updated_at,
      deleted,
    });

    it('같은 id 원격 행이 중복되면 노트가 두 번 생기지 않는다', () => {
      const res = mergeNotesWithRemote([], [remote('a', 1000, false), remote('a', 1000, false)]);
      expect(res.notes.map((n) => n.id)).toEqual(['a']);
    });

    it('같은 시각의 [활성, 툼스톤] 중복이면 툼스톤을 우선해 되살아나지 않는다', () => {
      const res = mergeNotesWithRemote([], [remote('a', 1000, false), remote('a', 1000, true)]);
      expect(res.notes).toEqual([]);
    });

    it('중복 중 더 최신 행을 쓴다', () => {
      const res = mergeNotesWithRemote([], [remote('a', 2000, false), remote('a', 1000, true)]);
      expect(res.notes.map((n) => n.id)).toEqual(['a']);
    });

    it('Supabase 설정이 없으면 삭제 대기열을 비우지 않는다', async () => {
      saveSupabaseConfig('', '');
      await expect(deleteWithRetryQueue('u1', 'notes', ['n1'])).rejects.toThrow();
      expect(getPendingDeletes('u1').notes).toEqual(['n1']);
      await expect(flushPendingDeletes('u1')).rejects.toThrow();
      expect(getPendingDeletes('u1').notes).toEqual(['n1']);
    });

    it('upsert 배치에서 같은 id는 하나만 보낸다', async () => {
      mockUpsert.mockResolvedValue({ error: null });
      const n1 = { ...createEmptyNote({ id: 'n1', title: 'v1' }), updatedAt: 1 };
      const n1b = { ...n1, title: 'v2', updatedAt: 2 };
      await upsertNotes('u1', [n1, n1b]);
      const rows = mockUpsert.mock.calls[0][0] as Array<{ id: string; data: { title: string } }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].data.title).toBe('v2');

      mockUpsert.mockClear();
      await softDeleteNotes('u1', ['x', 'x']);
      expect(mockUpsert.mock.calls[0][0]).toHaveLength(1);
    });

    it('소프트 삭제는 150개 단위로 나눠 보낸다', async () => {
      mockUpsert.mockResolvedValue({ error: null });
      await softDeleteNotes('u1', Array.from({ length: 301 }, (_, i) => `n${i}`));
      expect(mockUpsert).toHaveBeenCalledTimes(3);
    });

    it('pageSize가 0 이하면 무한 루프 대신 예외를 던진다', async () => {
      await expect(fetchAllPages(async () => ({ data: [], error: null }), 0)).rejects.toThrow();
    });

    it('로그아웃 이후 게스트로 만든 항목만 새 계정으로 가져간다', () => {
      setLoggedOutAt(5000);
      expect(getLoggedOutAt()).toBe(5000);
      const items = [
        { id: 'old', createdAt: 4000 },
        { id: 'guest', createdAt: 6000 },
      ];
      expect(pickItemsCreatedAfter(items, getLoggedOutAt()).map((i) => i.id)).toEqual(['guest']);
      expect(pickItemsCreatedAfter(items, null)).toEqual([]);
    });

    it('계정 전환 백업은 이전 사용자별로 저장되고, 저장 실패 시 false를 돌려준다', () => {
      expect(saveAccountSwitchBackup('uA', { notes: [] })).toBe(true);
      expect([...lsStore.keys()].some((k) => k.endsWith(':uA'))).toBe(true);

      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          getItem: () => null,
          setItem: () => {
            throw new Error('QuotaExceededError');
          },
          removeItem: () => {},
        },
        configurable: true,
      });
      expect(saveAccountSwitchBackup('uA', { notes: [] })).toBe(false);
    });
  });

  describe('계정 전환 백업 정리', () => {
    it(`백업은 최근 3개 계정만 남긴다`, () => {
      for (const uid of ['u1', 'u2', 'u3', 'u4']) {
        expect(saveAccountSwitchBackup(uid, { notes: [] })).toBe(true);
      }
      const backupKeys = [...lsStore.keys()].filter((k) => k.includes('accountSwitchBackup.v1:'));
      expect(backupKeys.map((k) => k.split(':').pop()).sort()).toEqual(['u2', 'u3', 'u4']);
    });

    it('용량이 부족하면 오래된 백업을 지우고 다시 저장한다', () => {
      saveAccountSwitchBackup('old', { notes: [] });
      let failOnce = true;
      const store = lsStore;
      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            if (k.endsWith(':new') && failOnce) {
              failOnce = false;
              throw new Error('QuotaExceededError');
            }
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
        configurable: true,
      });
      expect(saveAccountSwitchBackup('new', { notes: [] })).toBe(true);
      expect([...store.keys()].some((k) => k.endsWith('accountSwitchBackup.v1:old'))).toBe(false);
      expect([...store.keys()].some((k) => k.endsWith('accountSwitchBackup.v1:new'))).toBe(true);
    });
  });
});
