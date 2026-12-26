import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyNote, Project } from '../Note';

const { mockSignInWithOAuth, mockExchangeCodeForSession, mockCreateClient, mockFrom } = vi.hoisted(() => {
  const mockSignInWithOAuth = vi.fn();
  const mockExchangeCodeForSession = vi.fn();
  const mockFrom = vi.fn();
  const mockCreateClient = vi.fn(() => ({
    from: mockFrom,
    auth: {
      signInWithOAuth: mockSignInWithOAuth,
      exchangeCodeForSession: mockExchangeCodeForSession,
      getSession: vi.fn(),
      getUser: vi.fn(),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  }));
  return { mockSignInWithOAuth, mockExchangeCodeForSession, mockCreateClient, mockFrom };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: mockCreateClient,
}));

import {
  SUPABASE_CONFIG_STORAGE_KEY,
  formatSupabaseError,
  getSupabaseClient,
  mergeNotesWithRemote,
  mergeProjectsWithRemote,
  pullAll,
  pullNoteHistory,
  resolvePrimarySyncEngine,
  resolveSupabaseConfig,
  saveSupabaseConfig,
  signInWithGoogle,
  upsertNotes,
} from '../SupabaseService';

describe('SupabaseService', () => {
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
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  describe('resolveSupabaseConfig & getSupabaseClient', () => {
    it('환경 변수(env)가 설정되어 있으면 env 소스로 반환한다', () => {
      const cfg = resolveSupabaseConfig({
        VITE_SUPABASE_URL: 'https://env-proj.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'env-anon-key',
      });
      expect(cfg).toEqual({
        url: 'https://env-proj.supabase.co',
        anonKey: 'env-anon-key',
        source: 'env',
      });
    });

    it('환경 변수가 비어 있으면 localStorage 설정을 반환한다', () => {
      lsStore.set(
        SUPABASE_CONFIG_STORAGE_KEY,
        JSON.stringify({ url: 'https://ls-proj.supabase.co', anonKey: 'ls-key' }),
      );
      const cfg = resolveSupabaseConfig({ VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' });
      expect(cfg).toEqual({
        url: 'https://ls-proj.supabase.co',
        anonKey: 'ls-key',
        source: 'localStorage',
      });
    });

    it('설정이 전혀 없으면 null을 반환하고 getSupabaseClient()도 null을 반환한다', () => {
      saveSupabaseConfig('', '');
      const cfg = resolveSupabaseConfig({ VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' });
      expect(cfg).toBeNull();
      expect(getSupabaseClient()).toBeNull();
    });
  });

  describe('mergeNotesWithRemote', () => {
    it('Last-Write-Wins(updatedAt) 기준으로 충돌을 해결하고 로컬이 최신이면 toPush에 포함한다', () => {
      const localNewer = { ...createEmptyNote({ id: 'n1', title: '로컬 최신' }), updatedAt: 2000 };
      const localOlder = { ...createEmptyNote({ id: 'n2', title: '로컬 구버전' }), updatedAt: 1000 };
      const localOnly = { ...createEmptyNote({ id: 'n3', title: '로컬 전용' }), updatedAt: 1500 };

      const remoteRows = [
        {
          id: 'n1',
          data: { ...createEmptyNote({ id: 'n1', title: '원격 구버전' }), updatedAt: 1000 },
          updated_at: 1000,
          deleted: false,
        },
        {
          id: 'n2',
          data: { ...createEmptyNote({ id: 'n2', title: '원격 최신' }), updatedAt: 3000 },
          updated_at: 3000,
          deleted: false,
        },
        {
          id: 'n4',
          data: { ...createEmptyNote({ id: 'n4', title: '원격 신규' }), updatedAt: 2500 },
          updated_at: 2500,
          deleted: false,
        },
      ];

      const res = mergeNotesWithRemote([localNewer, localOlder, localOnly], remoteRows);
      const byId = new Map(res.notes.map((n) => [n.id, n]));

      expect(byId.get('n1')?.title).toBe('로컬 최신');
      expect(byId.get('n2')?.title).toBe('원격 최신');
      expect(byId.get('n3')?.title).toBe('로컬 전용');
      expect(byId.get('n4')?.title).toBe('원격 신규');
      expect(res.toPush.map((n) => n.id)).toEqual(['n1', 'n3']);
    });

    it('원격 삭제 툼스톤(deleted: true)이 로컬 updatedAt보다 최신이면 로컬 노트를 제거한다', () => {
      const localToDelete = { ...createEmptyNote({ id: 'del-1', title: '삭제될 노트' }), updatedAt: 1000 };
      const localRestored = { ...createEmptyNote({ id: 'keep-1', title: '수정되어 유지' }), updatedAt: 5000 };

      const remoteRows = [
        { id: 'del-1', data: localToDelete, updated_at: 2000, deleted: true },
        { id: 'keep-1', data: localRestored, updated_at: 3000, deleted: true },
      ];

      const res = mergeNotesWithRemote([localToDelete, localRestored], remoteRows);
      expect(res.notes.map((n) => n.id)).toEqual(['keep-1']);
      expect(res.toPush.map((n) => n.id)).toEqual(['keep-1']);
    });

    it('병합 후 dedupeSeedTodos를 적용해 중복 초기 할일을 제거한다', () => {
      const seedFixed = {
        ...createEmptyNote({
          id: 'seed-todo-1',
          title: '빠른 입력(⌘N)으로 할일 하나 추가해 보기',
          createdAt: 2000,
        }),
        updatedAt: 2000,
      };
      const seedDup = {
        ...createEmptyNote({
          id: 'rand-seed-dup',
          title: '빠른 입력(⌘N)으로 할일 하나 추가해 보기',
          createdAt: 1000,
        }),
        updatedAt: 1000,
      };

      const res = mergeNotesWithRemote([seedDup], [
        { id: 'seed-todo-1', data: seedFixed, updated_at: 2000, deleted: false },
      ]);

      expect(res.notes.map((n) => n.id)).toEqual(['seed-todo-1']);
      expect(res.removedSeedIds).toEqual(['rand-seed-dup']);
    });

    it('원격 노트가 최신이어도 로컬 이력은 유지하고 원격 data에 남은(구버전) 이력과 합친다', () => {
      const local = {
        ...createEmptyNote({ id: 'n1', title: '로컬' }),
        updatedAt: 1000,
        history: [{ title: 'L', content: '', tags: [], savedAt: 900 }],
      };
      const remoteData = {
        ...createEmptyNote({ id: 'n1', title: '원격' }),
        updatedAt: 2000,
        history: [{ title: 'R', content: '', tags: [], savedAt: 1500 }],
      };
      const res = mergeNotesWithRemote([local], [{ id: 'n1', data: remoteData, updated_at: 2000, deleted: false }]);
      expect(res.notes[0].title).toBe('원격');
      expect(res.notes[0].history.map((h) => h.savedAt)).toEqual([1500, 900]);
    });

    it('증분 병합(partialSince)에서는 원격 응답에 없는 로컬 노트를 유지하고, since 이후 수정분만 업로드한다', () => {
      const untouched = { ...createEmptyNote({ id: 'old', title: '이미 동기화됨' }), updatedAt: 1000 };
      const editedOffline = { ...createEmptyNote({ id: 'new', title: '오프라인 수정' }), updatedAt: 6000 };
      const remoteNew = {
        id: 'r1',
        data: { ...createEmptyNote({ id: 'r1', title: '다른 기기 신규' }), updatedAt: 5500 },
        updated_at: 5500,
        deleted: false,
      };

      const res = mergeNotesWithRemote([untouched, editedOffline], [remoteNew], { partialSince: 5000 });

      expect(res.notes.map((n) => n.id).sort()).toEqual(['new', 'old', 'r1']);
      expect(res.toPush.map((n) => n.id)).toEqual(['new']);
    });
  });

  describe('mergeProjectsWithRemote', () => {
    it('프로젝트도 LWW 및 삭제 툼스톤을 반영하여 병합한다', () => {
      const p1: Project = { id: 'p1', name: '로컬 최신 폴더', icon: '📁', createdAt: 1000, updatedAt: 3000 };
      const p2: Project = { id: 'p2', name: '삭제될 폴더', icon: '📁', createdAt: 1000, updatedAt: 1000 };

      const res = mergeProjectsWithRemote([p1, p2], [
        {
          id: 'p1',
          data: { id: 'p1', name: '원격 구버전', icon: '📁', createdAt: 1000, updatedAt: 1500 },
          updated_at: 1500,
          deleted: false,
        },
        {
          id: 'p2',
          data: p2,
          updated_at: 2000,
          deleted: true,
        },
        {
          id: 'p3',
          data: { id: 'p3', name: '원격 새 폴더', icon: '🚀', createdAt: 1000, updatedAt: 2500 },
          updated_at: 2500,
          deleted: false,
        },
      ]);

      expect(res.projects.map((p) => p.id)).toEqual(['p1', 'p3']);
      expect(res.projects[0].name).toBe('로컬 최신 폴더');
      expect(res.toPush.map((p) => p.id)).toEqual(['p1']);
    });

    it('증분 병합(partialSince)에서는 원격 응답에 없는 프로젝트를 재업로드하지 않는다', () => {
      const p1: Project = { id: 'p1', name: '기존', icon: '📁', createdAt: 1000, updatedAt: 1000 };
      const res = mergeProjectsWithRemote([p1], [], { partialSince: 5000 });
      expect(res.projects.map((p) => p.id)).toEqual(['p1']);
      expect(res.toPush).toEqual([]);
    });
  });

  describe('원격 조회·업로드 (pullAll / pullNoteHistory / upsertNotes)', () => {
    type Call = { op: string; args: unknown[] };
    /** supabase-js 쿼리 빌더 체인을 흉내 내고, 테이블별 호출을 기록한다 */
    const setupClient = (tableData: Record<string, unknown[]> = {}) => {
      saveSupabaseConfig('https://pull-test.supabase.co', 'pull-key');
      const calls: Record<string, Call[]> = {};
      mockFrom.mockImplementation((table: string) => {
        const log = (calls[table] ??= []);
        let range: [number, number] | null = null;
        const q: Record<string, unknown> = {};
        let limitN: number | null = null;
        let afterFilter: string | null = null;
        let selectCols = '';
        for (const op of ['eq', 'gt', 'order', 'upsert']) {
          q[op] = (...args: unknown[]) => {
            log.push({ op, args });
            return q;
          };
        }
        q.select = (...args: unknown[]) => {
          log.push({ op: 'select', args });
          selectCols = String(args[0] ?? '');
          return q;
        };
        q.or = (filter: string) => {
          log.push({ op: 'or', args: [filter] });
          afterFilter = filter;
          return q;
        };
        q.limit = (n: number) => {
          log.push({ op: 'limit', args: [n] });
          limitN = n;
          return q;
        };
        q.range = (from: number, to: number) => {
          log.push({ op: 'range', args: [from, to] });
          range = [from, to];
          return q;
        };
        q.maybeSingle = () => Promise.resolve({ data: null, error: null });
        q.then = (resolve: (v: unknown) => unknown) => {
          if (missingServerColumn && selectCols.includes('server_updated_at')) {
            return Promise.resolve({
              data: null,
              error: { code: '42703', message: `column ${table}.server_updated_at does not exist` },
            }).then(resolve);
          }
          let all = (tableData[table] ?? []) as Array<{ id: string; server_updated_at?: number }>;
          if (afterFilter) {
            // keyset: server_updated_at.gt.T,and(server_updated_at.eq.T,id.gt."ID")
            const m = /server_updated_at\.gt\.(\d+),and\(server_updated_at\.eq\.(\d+),id\.gt\.(".*")\)/.exec(afterFilter);
            if (m) {
              const ts = Number(m[1]);
              const id = JSON.parse(m[3]) as string;
              all = all.filter(
                (r) => Number(r.server_updated_at) > ts || (Number(r.server_updated_at) === ts && r.id > id),
              );
            }
          }
          let data: unknown[] = range ? all.slice(range[0], range[1] + 1) : all;
          if (limitN !== null) data = data.slice(0, limitN);
          return Promise.resolve({ data, error: null }).then(resolve);
        };
        return q;
      });
      return calls;
    };
    let missingServerColumn = false;
    beforeEach(() => {
      missingServerColumn = false;
    });
    const opsOf = (calls: Call[] | undefined, op: string) => (calls ?? []).filter((c) => c.op === op).map((c) => c.args);

    it('since가 있으면 노트·프로젝트에 updated_at > since 필터를 걸고 설정에는 걸지 않는다', async () => {
      const calls = setupClient();
      await pullAll('u1', { since: 1234, cursorColumn: 'updated_at' });
      expect(opsOf(calls.bullsnote_notes, 'gt')).toEqual([['updated_at', 1234]]);
      expect(opsOf(calls.bullsnote_projects, 'gt')).toEqual([['updated_at', 1234]]);
      expect(opsOf(calls.bullsnote_settings, 'gt')).toEqual([]);
    });

    it('since가 없으면 전체를 조회한다', async () => {
      const calls = setupClient();
      await pullAll('u1', { cursorColumn: 'updated_at' });
      expect(opsOf(calls.bullsnote_notes, 'gt')).toEqual([]);
      expect(opsOf(calls.bullsnote_projects, 'gt')).toEqual([]);
    });

    it('페이지 크기(PULL_PAGE_SIZE)를 넘으면 페이지를 나눠 모두 받는다', async () => {
      const rows = Array.from({ length: 1200 }, (_, i) => ({ id: `n${i}`, data: {}, updated_at: i, deleted: false }));
      const calls = setupClient({ bullsnote_notes: rows });
      const res = await pullAll('u1', { cursorColumn: 'updated_at' });
      expect(res.notes).toHaveLength(1200);
      expect(opsOf(calls.bullsnote_notes, 'range')).toEqual([
        [0, 499],
        [500, 999],
        [1000, 1499],
      ]);
    });

    it('기본(서버 시각 커서)은 server_updated_at > since 로 조회하고 서버 시각 순으로 받는다', async () => {
      const calls = setupClient();
      const res = await pullAll('u1', { since: 1234 });
      expect(res.cursorColumn).toBe('server_updated_at');
      expect(opsOf(calls.bullsnote_notes, 'gt')).toEqual([['server_updated_at', 1234]]);
      expect(opsOf(calls.bullsnote_projects, 'gt')).toEqual([['server_updated_at', 1234]]);
      expect(opsOf(calls.bullsnote_notes, 'order')[0]).toEqual(['server_updated_at', { ascending: true }]);
      expect(String(opsOf(calls.bullsnote_notes, 'select')[0][0])).toContain('server_updated_at');
    });

    it('서버 시각 커서는 keyset 방식으로 마지막 행 뒤만 이어서 받는다 (같은 시각 행도 빠짐없이)', async () => {
      // 1200행, 페이지 경계(499/500)에 같은 server_updated_at이 걸치도록 구성
      const rows = Array.from({ length: 1200 }, (_, i) => ({
        id: `n${String(i).padStart(4, '0')}`,
        data: {},
        updated_at: i,
        deleted: false,
        server_updated_at: Math.floor(i / 3),
      }));
      const calls = setupClient({ bullsnote_notes: rows });
      const res = await pullAll('u1');
      expect(res.notes).toHaveLength(1200);
      expect(new Set(res.notes.map((n) => n.id)).size).toBe(1200);
      expect(opsOf(calls.bullsnote_notes, 'range')).toEqual([]);
      const ors = opsOf(calls.bullsnote_notes, 'or').map((a) => String(a[0]));
      expect(ors).toEqual([
        'server_updated_at.gt.166,and(server_updated_at.eq.166,id.gt."n0499")',
        'server_updated_at.gt.333,and(server_updated_at.eq.333,id.gt."n0999")',
      ]);
    });

    it('server_updated_at 컬럼이 없으면(마이그레이션 전) 기기 시각 커서로 자동 전환한다', async () => {
      const rows = [{ id: 'n1', data: {}, updated_at: 10, deleted: false }];
      const calls = setupClient({ bullsnote_notes: rows });
      missingServerColumn = true;
      const res = await pullAll('u1', { since: 5 });
      expect(res.cursorColumn).toBe('updated_at');
      expect(res.notes.map((n) => n.id)).toEqual(['n1']);
      expect(opsOf(calls.bullsnote_notes, 'gt')).toContainEqual(['updated_at', 5]);
    });

    it('컬럼이 없다고 확인되면 한동안은 서버 커서 요청을 다시 보내지 않는다', async () => {
      const rows = [{ id: 'n1', data: {}, updated_at: 10, deleted: false }];
      setupClient({ bullsnote_notes: rows });
      missingServerColumn = true;
      await pullAll('u1');
      const calls2 = setupClient({ bullsnote_notes: rows });
      const res = await pullAll('u1');
      expect(res.cursorColumn).toBe('updated_at');
      const selects = (calls2.bullsnote_notes ?? []).filter((c) => c.op === 'select').map((c) => String(c.args[0]));
      expect(selects.some((sel) => sel.includes('server_updated_at'))).toBe(false);
    });

    it('42703이라도 다른 컬럼 문제면 폴백하지 않고 던진다', async () => {
      setupClient();
      const base = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        const q = base(table) as Record<string, unknown>;
        if (table === 'bullsnote_notes') {
          q.then = (resolve: (v: unknown) => unknown) =>
            Promise.resolve({ data: null, error: { code: '42703', message: 'column bullsnote_notes.deleted does not exist' } }).then(
              resolve,
            );
        }
        return q;
      });
      await expect(pullAll('u1')).rejects.toThrow();
    });

    it('컬럼 누락이 아닌 오류는 전환하지 않고 그대로 던진다', async () => {
      setupClient();
      const base = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        const q = base(table) as Record<string, unknown>;
        if (table === 'bullsnote_notes') {
          q.then = (resolve: (v: unknown) => unknown) =>
            Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement' } }).then(resolve);
        }
        return q;
      });
      await expect(pullAll('u1')).rejects.toThrow();
    });

    it('pullNoteHistory는 server_at > since 행만, 서버 시각 순으로 받는다', async () => {
      const calls = setupClient({
        bullsnote_note_history: [{ note_id: 'n1', saved_at: 5, snapshot: {}, server_at: 99 }],
      });
      const rows = await pullNoteHistory('u1', { since: 50 });
      expect(rows).toHaveLength(1);
      expect(opsOf(calls.bullsnote_note_history, 'gt')).toEqual([['server_at', 50]]);
      expect(opsOf(calls.bullsnote_note_history, 'order')[0]).toEqual(['server_at', { ascending: true }]);
    });

    it('이력 테이블이 아직 없으면(마이그레이션 전) 이력만 건너뛰고 오류를 내지 않는다', async () => {
      setupClient();
      const base = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        const q = base(table) as Record<string, unknown>;
        if (table === 'bullsnote_note_history') {
          q.then = (resolve: (v: unknown) => unknown) =>
            Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }).then(resolve);
        }
        return q;
      });
      await expect(pullNoteHistory('u1')).resolves.toEqual([]);
      const note = { ...createEmptyNote({ id: 'n1' }), history: [{ title: '', content: '', tags: [], savedAt: 1 }] };
      await expect(upsertNotes('u1', [note])).resolves.toBeUndefined();
    });

    it('upsertNotes는 노트 행에서 history를 빼고, 기준 이후 스냅샷만 이력 테이블에 중복 무시로 올린다', async () => {
      const calls = setupClient();
      const note = {
        ...createEmptyNote({ id: 'n1' }),
        updatedAt: 40,
        history: [
          { title: 'b', content: '', tags: [], savedAt: 30 },
          { title: 'a', content: '', tags: [], savedAt: 10 },
        ],
      };
      await upsertNotes('u1', [note], { historyBaselines: new Map([['n1', 20]]) });

      const noteRows = opsOf(calls.bullsnote_notes, 'upsert')[0][0] as { data: { history: unknown[] } }[];
      expect(noteRows[0].data.history).toEqual([]);

      const [histRows, histOpts] = opsOf(calls.bullsnote_note_history, 'upsert')[0] as [
        { saved_at: number }[],
        Record<string, unknown>,
      ];
      expect(histRows.map((r) => r.saved_at)).toEqual([30]);
      expect(histOpts).toEqual({ onConflict: 'user_id,note_id,saved_at', ignoreDuplicates: true });
    });
  });

  describe('formatSupabaseError', () => {
    it('주요 Supabase Auth 오류를 한국어로 변환한다', () => {
      expect(formatSupabaseError({ message: 'Invalid login credentials' })).toContain('이메일 또는 비밀번호');
      expect(formatSupabaseError({ message: 'Email not confirmed' })).toContain('이메일 인증');
      expect(formatSupabaseError({ message: 'User already registered' })).toContain('이미 가입된 이메일');
      expect(formatSupabaseError({ message: 'Password should be at least 6 characters' })).toContain('최소 6자');
      expect(formatSupabaseError(new Error('Failed to fetch'))).toContain('네트워크 연결');
    });
  });

  describe('resolvePrimarySyncEngine', () => {
    it('Supabase 사용자가 로그인되어 있으면 Google Drive 활성화 여부와 무관하게 supabase를 반환한다', () => {
      expect(resolvePrimarySyncEngine({ id: 'u1', email: 'a@b.com' }, false)).toBe('supabase');
      expect(resolvePrimarySyncEngine({ id: 'u1', email: 'a@b.com' }, true)).toBe('supabase');
      expect(resolvePrimarySyncEngine({ id: 'u1', email: 'a@b.com' })).toBe('supabase');
    });

    it('Supabase 미로그인 상태에서는 Google Drive 활성화 여부와 무관하게 local을 반환한다 (Drive 자동 동기화 비활성화)', () => {
      expect(resolvePrimarySyncEngine(null, true)).toBe('local');
      expect(resolvePrimarySyncEngine(undefined, true)).toBe('local');
      expect(resolvePrimarySyncEngine(null, false)).toBe('local');
      expect(resolvePrimarySyncEngine(undefined, undefined)).toBe('local');
    });
  });

  describe('signInWithGoogle (PKCE Loopback & Web Redirect)', () => {
    it('Electron 환경에서는 루프백 서버 준비 -> OAuth URL 생성 -> 콜백 대기 -> exchangeCodeForSession 순서로 PKCE 로그인을 완료한다', async () => {
      saveSupabaseConfig('https://test-proj.supabase.co', 'test-anon-key');
      const prepareSupabaseLoopback = vi.fn().mockResolvedValue({
        success: true,
        callbackUrl: 'http://127.0.0.1:54321/auth/callback',
      });
      const awaitSupabaseCallback = vi.fn().mockResolvedValue({
        success: true,
        code: 'pkce-auth-code',
      });

      Object.defineProperty(globalThis, 'window', {
        value: {
          location: { origin: 'http://localhost:5190', pathname: '/' },
          bullsNote: {
            googleAuth: {
              prepareSupabaseLoopback,
              awaitSupabaseCallback,
            },
          },
        },
        configurable: true,
      });

      mockSignInWithOAuth.mockResolvedValue({
        data: { url: 'https://test-proj.supabase.co/auth/v1/authorize?provider=google' },
        error: null,
      });
      mockExchangeCodeForSession.mockResolvedValue({
        data: {
          user: {
            id: 'user-123',
            email: 'tester@gmail.com',
            user_metadata: { full_name: '홍길동' },
            app_metadata: { provider: 'google' },
          },
        },
        error: null,
      });

      const res = await signInWithGoogle();

      expect(mockCreateClient).toHaveBeenCalledWith(
        'https://test-proj.supabase.co',
        'test-anon-key',
        expect.objectContaining({
          auth: expect.objectContaining({
            flowType: 'pkce',
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
          }),
        }),
      );
      expect(prepareSupabaseLoopback).toHaveBeenCalledTimes(1);
      expect(mockSignInWithOAuth).toHaveBeenCalledWith({
        provider: 'google',
        options: {
          redirectTo: 'http://127.0.0.1:54321/auth/callback',
          skipBrowserRedirect: true,
        },
      });
      expect(awaitSupabaseCallback).toHaveBeenCalledWith(
        'https://test-proj.supabase.co/auth/v1/authorize?provider=google',
      );
      expect(mockExchangeCodeForSession).toHaveBeenCalledWith('pkce-auth-code');
      expect(res).toEqual({
        success: true,
        user: {
          id: 'user-123',
          email: 'tester@gmail.com',
          name: '홍길동',
          avatarUrl: undefined,
          provider: 'google',
        },
      });
    });

    it('Electron 루프백 콜백이 실패하면 exchangeCodeForSession을 호출하지 않고 오류를 반환한다', async () => {
      saveSupabaseConfig('https://test-proj.supabase.co', 'test-anon-key');
      const prepareSupabaseLoopback = vi.fn().mockResolvedValue({
        success: true,
        callbackUrl: 'http://127.0.0.1:54321/auth/callback',
      });
      const awaitSupabaseCallback = vi.fn().mockResolvedValue({
        success: false,
        error: '사용자가 로그인을 취소했습니다.',
      });

      Object.defineProperty(globalThis, 'window', {
        value: {
          location: { origin: 'http://localhost:5190', pathname: '/' },
          bullsNote: {
            googleAuth: {
              prepareSupabaseLoopback,
              awaitSupabaseCallback,
            },
          },
        },
        configurable: true,
      });

      mockSignInWithOAuth.mockResolvedValue({
        data: { url: 'https://test-proj.supabase.co/auth/v1/authorize?provider=google' },
        error: null,
      });

      const res = await signInWithGoogle();

      expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
      expect(res).toEqual({ success: false, error: '사용자가 로그인을 취소했습니다.' });
    });

    it('웹/모바일 PWA 환경에서는 기본 리디렉션 OAuth 흐름을 사용한다', async () => {
      saveSupabaseConfig('https://test-proj.supabase.co', 'test-anon-key');
      Object.defineProperty(globalThis, 'window', {
        value: {
          location: { origin: 'https://bullseye73.github.io', pathname: '/bullsNote/' },
        },
        configurable: true,
      });

      mockSignInWithOAuth.mockResolvedValue({ data: {}, error: null });

      const res = await signInWithGoogle();

      expect(mockSignInWithOAuth).toHaveBeenCalledWith({
        provider: 'google',
        options: {
          redirectTo: 'https://bullseye73.github.io/bullsNote/',
        },
      });
      expect(res).toEqual({ success: true });
    });
  });
});
