// MODEL: Supabase Auth & Cloud Sync 서비스
import { createClient, SupabaseClient, User } from '@supabase/supabase-js';
import { Note, Project } from './Note';
import { dedupeSeedTodos } from './NoteRepository';
import { CustomTodoStatus, TodoStatusLabels } from './TodoService';

export const SUPABASE_CONFIG_STORAGE_KEY = 'bullsnote.supabase.config.v1';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  source: 'env' | 'localStorage';
}

export interface SupabaseUserInfo {
  id: string;
  email?: string;
  name?: string;
  avatarUrl?: string;
  provider?: string;
}

export interface RemoteNoteRow {
  id: string;
  user_id?: string;
  data: Note;
  updated_at: number;
  deleted: boolean;
}

export interface RemoteProjectRow {
  id: string;
  user_id?: string;
  data: Project;
  updated_at: number;
  deleted: boolean;
}

export interface SupabaseSettingsPayload {
  todoStatusLabels?: TodoStatusLabels;
  customTodoStatuses?: CustomTodoStatus[];
  updatedAt?: number;
}

export interface RemoteSettingsRow {
  user_id?: string;
  data: SupabaseSettingsPayload;
  updated_at: number;
  deleted?: boolean;
}

export type PrimarySyncEngine = 'supabase' | 'local';

export function resolvePrimarySyncEngine(
  supabaseUser: SupabaseUserInfo | null | undefined,
  _googleDriveEnabled?: boolean,
): PrimarySyncEngine {
  return supabaseUser ? 'supabase' : 'local';
}

export interface AuthResult {
  success: boolean;
  user?: SupabaseUserInfo | null;
  needsEmailConfirmation?: boolean;
  alreadyRegistered?: boolean;
  error?: string;
}

let cachedClient: SupabaseClient | null = null;
let cachedClientKey = '';

function getRedirectUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.location.origin + window.location.pathname;
}

function mapUser(user: User | null | undefined): SupabaseUserInfo | null {
  if (!user) return null;
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const name =
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    (typeof meta.name === 'string' && meta.name.trim()) ||
    undefined;
  const avatarUrl =
    (typeof meta.avatar_url === 'string' && meta.avatar_url.trim()) ||
    (typeof meta.picture === 'string' && meta.picture.trim()) ||
    undefined;
  const provider =
    typeof user.app_metadata?.provider === 'string' ? user.app_metadata.provider : undefined;
  return {
    id: user.id,
    email: user.email || undefined,
    name,
    avatarUrl,
    provider,
  };
}

export function resolveSupabaseConfig(envOverride?: {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}): SupabaseConfig | null {
  const envSource =
    envOverride ??
    ((typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: Record<string, string | undefined> }).env) ||
      {});

  const envUrl = typeof envSource.VITE_SUPABASE_URL === 'string' ? envSource.VITE_SUPABASE_URL.trim() : '';
  const envKey =
    typeof envSource.VITE_SUPABASE_ANON_KEY === 'string' ? envSource.VITE_SUPABASE_ANON_KEY.trim() : '';

  if (envUrl && envKey) {
    return { url: envUrl, anonKey: envKey, source: 'env' };
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(SUPABASE_CONFIG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { url?: unknown; anonKey?: unknown };
        const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
        const anonKey = typeof parsed.anonKey === 'string' ? parsed.anonKey.trim() : '';
        if (url && anonKey) {
          return { url, anonKey, source: 'localStorage' };
        }
      }
    } catch {
      /* ignore invalid JSON */
    }
  }

  return null;
}

export function saveSupabaseConfig(url: string, anonKey: string): SupabaseConfig | null {
  const cleanUrl = url.trim();
  const cleanKey = anonKey.trim();
  if (typeof localStorage !== 'undefined') {
    if (!cleanUrl || !cleanKey) {
      localStorage.removeItem(SUPABASE_CONFIG_STORAGE_KEY);
    } else {
      localStorage.setItem(
        SUPABASE_CONFIG_STORAGE_KEY,
        JSON.stringify({ url: cleanUrl, anonKey: cleanKey }),
      );
    }
  }
  cachedClient = null;
  cachedClientKey = '';
  return resolveSupabaseConfig();
}

export function isSupabaseConfigured(): boolean {
  return resolveSupabaseConfig() !== null;
}

export function getSupabaseClient(): SupabaseClient | null {
  const cfg = resolveSupabaseConfig();
  if (!cfg) {
    cachedClient = null;
    cachedClientKey = '';
    return null;
  }
  const key = `${cfg.url}|${cfg.anonKey}`;
  if (cachedClient && cachedClientKey === key) {
    return cachedClient;
  }
  cachedClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  cachedClientKey = key;
  return cachedClient;
}

export function formatSupabaseError(err: unknown): string {
  if (!err) return '알 수 없는 오류가 발생했습니다.';
  const rawMessage =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err);

  const msg = rawMessage.trim();
  const lower = msg.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return '이메일 또는 비밀번호가 올바르지 않습니다. (Google로 가입한 계정이라면 [Google로 계속하기] 또는 [매직링크]를 이용해주세요)';
  }
  if (lower.includes('email not confirmed')) {
    return '이메일 인증이 완료되지 않았습니다. 메일함에서 인증 링크를 확인해주세요.';
  }
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return '이미 가입된 이메일 주소입니다.';
  }
  if (lower.includes('password should be at least')) {
    return '비밀번호는 최소 6자 이상이어야 합니다.';
  }
  if (lower.includes('unable to validate email address') || lower.includes('invalid email')) {
    return '올바른 이메일 주소 형식이 아닙니다.';
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('for security purposes, you can only request this after')
  ) {
    return '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.';
  }
  if (lower.includes('signup is disabled') || lower.includes('signups not allowed')) {
    return '현재 신규 회원가입이 비활성화되어 있습니다.';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return '네트워크 연결을 확인해주세요. Supabase URL이 올바른지도 확인해보세요.';
  }
  if (lower.includes('provider is not enabled')) {
    return '해당 로그인 방식(Provider)이 Supabase 대시보드에서 활성화되지 않았습니다.';
  }
  return msg || '인증 처리 중 오류가 발생했습니다.';
}

export async function getCurrentUser(): Promise<SupabaseUserInfo | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData?.session?.user) {
      return mapUser(sessionData.session.user);
    }
    const { data, error } = await client.auth.getUser();
    if (error) return null;
    return mapUser(data.user);
  } catch {
    return null;
  }
}

export function onAuthStateChange(cb: (user: SupabaseUserInfo | null) => void): () => void {
  const client = getSupabaseClient();
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    cb(mapUser(session?.user));
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

export async function signUpWithEmail(email: string, password: string, name?: string): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  try {
    const cleanName = name?.trim();
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: getRedirectUrl(),
        ...(cleanName ? { data: { full_name: cleanName, name: cleanName } } : {}),
      },
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    // Supabase는 이메일 인증이 켜진 상태에서 이미 존재하는 이메일로 signUp 호출 시
    // 에러 대신 identities: []인 가짜 user를 반환하며 메일을 재발송하지 않는다.
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return {
        success: false,
        alreadyRegistered: true,
        error:
          '이미 가입된 이메일입니다. Google로 가입했다면 [Google로 계속하기]를 누르시고, 비밀번호를 잊었거나 이메일 인증 전이라면 아래 버튼을 이용해주세요.',
      };
    }
    const needsEmailConfirmation = Boolean(data.user && !data.session);
    return {
      success: true,
      user: mapUser(data.user),
      needsEmailConfirmation,
    };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function resendSignupConfirmation(email: string): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  const trimmed = email.trim();
  if (!trimmed) {
    return { success: false, error: '인증 메일을 받을 이메일 주소를 입력해주세요.' };
  }
  try {
    const { error } = await client.auth.resend({
      type: 'signup',
      email: trimmed,
      options: {
        emailRedirectTo: getRedirectUrl(),
      },
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function signInWithEmail(email: string, password: string): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    return {
      success: true,
      user: mapUser(data.user),
    };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function signInWithMagicLink(email: string): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  try {
    const { error } = await client.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: getRedirectUrl(),
      },
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function signInWithGoogle(): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  try {
    const googleAuth = typeof window !== 'undefined' ? window.bullsNote?.googleAuth : undefined;
    if (googleAuth?.prepareSupabaseLoopback && googleAuth?.awaitSupabaseCallback) {
      const prep = await googleAuth.prepareSupabaseLoopback();
      if (!prep.success || !prep.callbackUrl) {
        return { success: false, error: prep.error || '루프백 인증 서버를 시작할 수 없습니다.' };
      }

      const { data, error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: prep.callbackUrl,
          skipBrowserRedirect: true,
        },
      });
      if (error) {
        return { success: false, error: formatSupabaseError(error) };
      }
      if (!data?.url) {
        return { success: false, error: 'Google 인증 URL을 생성하지 못했습니다.' };
      }

      const cb = await googleAuth.awaitSupabaseCallback(data.url);
      if (!cb.success || !cb.code) {
        return { success: false, error: cb.error || 'Google 인증이 완료되지 않았습니다.' };
      }

      const { data: sessionData, error: exchangeError } = await client.auth.exchangeCodeForSession(cb.code);
      if (exchangeError) {
        return { success: false, error: formatSupabaseError(exchangeError) };
      }
      return { success: true, user: mapUser(sessionData?.user) };
    }

    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: getRedirectUrl(),
      },
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function resetPassword(email: string): Promise<AuthResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Supabase 연결 설정(URL / Anon Key)이 필요합니다.' };
  }
  try {
    const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: getRedirectUrl(),
    });
    if (error) {
      return { success: false, error: formatSupabaseError(error) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function signOut(): Promise<{ success: boolean; error?: string }> {
  const client = getSupabaseClient();
  if (!client) return { success: true };
  try {
    const { error } = await client.auth.signOut();
    if (error) return { success: false, error: formatSupabaseError(error) };
    return { success: true };
  } catch (err) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

/**
 * 같은 id의 원격 행이 중복으로 오면(페이지 경계에서 행이 밀린 경우 등) 하나만 고른다.
 * 더 최신(updated_at) 행을 쓰고, 같은 시각이면 삭제 툼스톤을 우선해 삭제된 항목이 되살아나지 않게 한다.
 */
function pickRemoteRow<T extends { updated_at: number; deleted: boolean }>(prev: T | undefined, next: T): T {
  if (!prev) return next;
  const prevAt = Number(prev.updated_at || 0);
  const nextAt = Number(next.updated_at || 0);
  if (nextAt > prevAt) return next;
  if (nextAt < prevAt) return prev;
  return next.deleted ? next : prev;
}

export function mergeNotesWithRemote(
  localNotes: Note[],
  remoteRows: RemoteNoteRow[],
): { notes: Note[]; toPush: Note[]; removedSeedIds: string[] } {
  const remoteMap = new Map<string, RemoteNoteRow>();
  for (const row of remoteRows) {
    if (row && typeof row.id === 'string') {
      remoteMap.set(row.id, pickRemoteRow(remoteMap.get(row.id), row));
    }
  }

  const localMap = new Map<string, Note>();
  for (const note of localNotes) {
    localMap.set(note.id, note);
  }

  const merged: Note[] = [];
  const toPush: Note[] = [];

  for (const local of localNotes) {
    const remote = remoteMap.get(local.id);
    if (!remote) {
      merged.push(local);
      toPush.push(local);
      continue;
    }

    const remoteUpdatedAt = Number(remote.updated_at || remote.data?.updatedAt || 0);
    const localUpdatedAt = Number(local.updatedAt || 0);

    if (remote.deleted) {
      if (remoteUpdatedAt > localUpdatedAt) {
        // 원격 삭제 툼스톤이 더 최신이면 로컬에서도 제거
        continue;
      }
      // 로컬 수정이 삭제 시각보다 최신이면 복원 및 푸시
      merged.push(local);
      toPush.push(local);
      continue;
    }

    if (remoteUpdatedAt > localUpdatedAt && remote.data && typeof remote.data === 'object') {
      merged.push({
        ...remote.data,
        id: remote.id,
        updatedAt: remoteUpdatedAt,
      });
    } else if (localUpdatedAt > remoteUpdatedAt) {
      merged.push(local);
      toPush.push(local);
    } else {
      merged.push(local);
    }
  }

  for (const remote of remoteMap.values()) {
    if (localMap.has(remote.id) || remote.deleted) continue;
    if (remote.data && typeof remote.data === 'object') {
      const remoteUpdatedAt = Number(remote.updated_at || remote.data.updatedAt || Date.now());
      merged.push({
        ...remote.data,
        id: remote.id,
        updatedAt: remoteUpdatedAt,
      });
    }
  }

  const deduped = dedupeSeedTodos(merged);
  const removedSet = new Set(deduped.removedIds);

  return {
    notes: deduped.notes,
    toPush: removedSet.size > 0 ? toPush.filter((n) => !removedSet.has(n.id)) : toPush,
    removedSeedIds: deduped.removedIds,
  };
}

export function mergeProjectsWithRemote(
  localProjects: Project[],
  remoteRows: RemoteProjectRow[],
): { projects: Project[]; toPush: Project[] } {
  const remoteMap = new Map<string, RemoteProjectRow>();
  for (const row of remoteRows) {
    if (row && typeof row.id === 'string') {
      remoteMap.set(row.id, pickRemoteRow(remoteMap.get(row.id), row));
    }
  }

  const localMap = new Map<string, Project>();
  for (const proj of localProjects) {
    localMap.set(proj.id, proj);
  }

  const merged: Project[] = [];
  const toPush: Project[] = [];

  for (const local of localProjects) {
    const remote = remoteMap.get(local.id);
    if (!remote) {
      merged.push(local);
      toPush.push(local);
      continue;
    }

    const remoteUpdatedAt = Number(remote.updated_at || remote.data?.updatedAt || 0);
    const localUpdatedAt = Number(local.updatedAt || 0);

    if (remote.deleted) {
      if (remoteUpdatedAt > localUpdatedAt) {
        continue;
      }
      merged.push(local);
      toPush.push(local);
      continue;
    }

    if (remoteUpdatedAt > localUpdatedAt && remote.data && typeof remote.data === 'object') {
      merged.push({
        ...remote.data,
        id: remote.id,
        updatedAt: remoteUpdatedAt,
      });
    } else if (localUpdatedAt > remoteUpdatedAt) {
      merged.push(local);
      toPush.push(local);
    } else {
      merged.push(local);
    }
  }

  for (const remote of remoteMap.values()) {
    if (localMap.has(remote.id) || remote.deleted) continue;
    if (remote.data && typeof remote.data === 'object') {
      const remoteUpdatedAt = Number(remote.updated_at || remote.data.updatedAt || Date.now());
      merged.push({
        ...remote.data,
        id: remote.id,
        updatedAt: remoteUpdatedAt,
      });
    }
  }

  return { projects: merged, toPush };
}

/** PostgREST 기본 max-rows(1000)보다 작게 잡아 한 페이지가 잘리지 않도록 한다. */
export const PULL_PAGE_SIZE = 500;

type PageResult<T> = { data: T[] | null; error: unknown };

/**
 * range()로 페이지를 끝까지 읽는다. 마지막 페이지가 pageSize보다 작으면 종료.
 * 정렬 키(id)를 고정해야 페이지 사이에 행이 겹치거나 빠지지 않는다.
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize: number = PULL_PAGE_SIZE,
): Promise<T[]> {
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    throw new Error('pageSize는 1 이상이어야 합니다.');
  }
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw new Error(formatSupabaseError(error));
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}

export async function pullAll(userId: string): Promise<{
  notes: RemoteNoteRow[];
  projects: RemoteProjectRow[];
  settings: RemoteSettingsRow | null;
}> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase가 설정되지 않았습니다.');
  }

  const [notes, projects, settingsRes] = await Promise.all([
    fetchAllPages<RemoteNoteRow>((from, to) =>
      client
        .from('bullsnote_notes')
        .select('id, user_id, data, updated_at, deleted')
        .eq('user_id', userId)
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<PageResult<RemoteNoteRow>>,
    ),
    fetchAllPages<RemoteProjectRow>((from, to) =>
      client
        .from('bullsnote_projects')
        .select('id, user_id, data, updated_at, deleted')
        .eq('user_id', userId)
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<PageResult<RemoteProjectRow>>,
    ),
    client
      .from('bullsnote_settings')
      .select('user_id, data, updated_at, deleted')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  if (settingsRes.error) throw new Error(formatSupabaseError(settingsRes.error));

  return {
    notes,
    projects,
    settings: (settingsRes.data ?? null) as RemoteSettingsRow | null,
  };
}

// --- 삭제 대기열: 소프트 삭제 요청이 실패(오프라인 등)해도 다음 동기화에서 재시도하고,
//     그 사이 원격에 남은 행이 로컬로 되살아나지 않도록 병합에서 제외한다. ---
export const PENDING_DELETES_STORAGE_PREFIX = 'bullsnote.supabase.pendingDeletes.v1:';

export interface PendingDeletes {
  notes: string[];
  projects: string[];
}

function pendingDeletesKey(userId: string): string {
  return PENDING_DELETES_STORAGE_PREFIX + userId;
}

export function getPendingDeletes(userId: string): PendingDeletes {
  const empty: PendingDeletes = { notes: [], projects: [] };
  if (typeof localStorage === 'undefined' || !userId) return empty;
  try {
    const raw = localStorage.getItem(pendingDeletesKey(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PendingDeletes>;
    const clean = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
    return { notes: clean(parsed.notes), projects: clean(parsed.projects) };
  } catch {
    return empty;
  }
}

function savePendingDeletes(userId: string, pending: PendingDeletes): void {
  if (typeof localStorage === 'undefined' || !userId) return;
  try {
    if (pending.notes.length === 0 && pending.projects.length === 0) {
      localStorage.removeItem(pendingDeletesKey(userId));
    } else {
      localStorage.setItem(pendingDeletesKey(userId), JSON.stringify(pending));
    }
  } catch {
    /* quota 등 저장 실패는 무시 (기존 동작과 동일하게 즉시 삭제 시도는 계속됨) */
  }
}

export function addPendingDeletes(userId: string, kind: keyof PendingDeletes, ids: string[]): void {
  if (ids.length === 0) return;
  const pending = getPendingDeletes(userId);
  const set = new Set(pending[kind]);
  for (const id of ids) set.add(id);
  pending[kind] = Array.from(set);
  savePendingDeletes(userId, pending);
}

export function removePendingDeletes(userId: string, kind: keyof PendingDeletes, ids: string[]): void {
  if (ids.length === 0) return;
  const pending = getPendingDeletes(userId);
  const done = new Set(ids);
  pending[kind] = pending[kind].filter((id) => !done.has(id));
  savePendingDeletes(userId, pending);
}

/** 대기열에 넣은 뒤 즉시 소프트 삭제를 시도하고, 성공한 항목만 대기열에서 뺀다. */
export async function deleteWithRetryQueue(
  userId: string,
  kind: keyof PendingDeletes,
  ids: string[],
): Promise<void> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return;
  addPendingDeletes(userId, kind, unique);
  requireClientForDelete();
  if (kind === 'notes') await softDeleteNotes(userId, unique);
  else await softDeleteProjects(userId, unique);
  removePendingDeletes(userId, kind, unique);
}

/** 클라이언트가 없으면 서버에 반영할 수 없으므로 대기열을 비우지 않도록 예외를 던진다. */
function requireClientForDelete(): void {
  if (!getSupabaseClient()) {
    throw new Error('Supabase가 설정되지 않아 삭제를 서버에 반영하지 못했습니다.');
  }
}

/** 대기 중인 삭제를 모두 서버에 반영한다. 실패하면 대기열은 그대로 남는다. */
export async function flushPendingDeletes(userId: string): Promise<void> {
  const pending = getPendingDeletes(userId);
  if (pending.notes.length === 0 && pending.projects.length === 0) return;
  requireClientForDelete();
  if (pending.notes.length > 0) {
    await softDeleteNotes(userId, pending.notes);
    removePendingDeletes(userId, 'notes', pending.notes);
  }
  if (pending.projects.length > 0) {
    await softDeleteProjects(userId, pending.projects);
    removePendingDeletes(userId, 'projects', pending.projects);
  }
}

/** 삭제 대기 중인 ID의 원격 행을 툼스톤으로 취급해, 병합 시 로컬로 되살아나지 않게 한다. */
export function maskPendingDeletedRows<T extends { id: string; deleted: boolean; updated_at: number }>(
  rows: T[],
  pendingIds: string[],
): T[] {
  if (pendingIds.length === 0) return rows;
  const pending = new Set(pendingIds);
  return rows.map((row) =>
    row && pending.has(row.id) ? { ...row, deleted: true, updated_at: Number.MAX_SAFE_INTEGER } : row,
  );
}

// --- 계정 전환 감지: 이 기기에서 마지막으로 클라우드 동기화한 사용자 ---
export const LAST_SYNCED_USER_STORAGE_KEY = 'bullsnote.supabase.lastSyncedUserId.v1';

export function getLastSyncedUserId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(LAST_SYNCED_USER_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function setLastSyncedUserId(userId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LAST_SYNCED_USER_STORAGE_KEY, userId);
  } catch {
    /* ignore */
  }
}

/**
 * 이 기기의 로컬 데이터가 다른 계정의 것인지 판단한다.
 * 한 번도 동기화한 적 없으면(게스트 → 첫 로그인) 로컬 데이터를 계정으로 올리는 기존 동작을 유지한다.
 */
export function isAccountSwitch(currentUserId: string, lastSyncedUserId: string | null): boolean {
  return Boolean(lastSyncedUserId) && lastSyncedUserId !== currentUserId;
}

// --- 로그아웃 시각: 로그아웃 후 게스트로 만든 항목은 다음 계정으로 가져가고, 이전 계정 데이터만 걸러낸다 ---
export const LOGGED_OUT_AT_STORAGE_KEY = 'bullsnote.supabase.loggedOutAt.v1';

export function setLoggedOutAt(ts: number): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LOGGED_OUT_AT_STORAGE_KEY, String(ts));
  } catch {
    /* ignore */
  }
}

export function getLoggedOutAt(): number | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const n = Number(localStorage.getItem(LOGGED_OUT_AT_STORAGE_KEY) || '');
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function clearLoggedOutAt(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LOGGED_OUT_AT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** 계정 전환 시 새 계정으로 가져갈 항목: 로그아웃 이후 게스트 상태에서 새로 만든 것만. */
export function pickItemsCreatedAfter<T extends { createdAt?: number }>(items: T[], since: number | null): T[] {
  if (since === null) return [];
  return items.filter((it) => Number(it.createdAt || 0) > since);
}

export const ACCOUNT_SWITCH_BACKUP_PREFIX = 'bullsnote.supabase.accountSwitchBackup.v1:';
export const ACCOUNT_SWITCH_BACKUP_INDEX_KEY = 'bullsnote.supabase.accountSwitchBackupIndex.v1';
/** 보관할 계정 전환 백업 개수 (localStorage 용량 보호) */
export const MAX_ACCOUNT_SWITCH_BACKUPS = 3;

function readBackupIndex(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNT_SWITCH_BACKUP_INDEX_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeBackupIndex(ids: string[]): void {
  try {
    localStorage.setItem(ACCOUNT_SWITCH_BACKUP_INDEX_KEY, JSON.stringify(ids));
  } catch {
    /* ignore */
  }
}

function removeBackup(userId: string): void {
  try {
    localStorage.removeItem(ACCOUNT_SWITCH_BACKUP_PREFIX + userId);
  } catch {
    /* ignore */
  }
}

/**
 * 계정 전환으로 로컬 데이터를 원격 데이터로 바꾸기 전에 이전 계정의 로컬 데이터를 보관한다.
 * 최근 MAX_ACCOUNT_SWITCH_BACKUPS개만 남기고, 용량이 부족하면 오래된 백업부터 지우고 다시 시도한다.
 * 그래도 저장하지 못하면 false를 돌려주며, 호출 측은 교체를 중단해야 한다.
 */
export function saveAccountSwitchBackup(previousUserId: string, payload: unknown): boolean {
  if (typeof localStorage === 'undefined') return false;
  let serialized: string;
  try {
    serialized = JSON.stringify({ savedAt: Date.now(), payload });
  } catch {
    return false;
  }

  // 최신 순서 유지: 같은 계정의 이전 백업은 이번 것으로 대체
  const index = readBackupIndex().filter((id) => id !== previousUserId);
  for (;;) {
    try {
      localStorage.setItem(ACCOUNT_SWITCH_BACKUP_PREFIX + previousUserId, serialized);
      break;
    } catch {
      const oldest = index.shift();
      if (!oldest) return false;
      removeBackup(oldest);
    }
  }
  index.push(previousUserId);
  while (index.length > MAX_ACCOUNT_SWITCH_BACKUPS) {
    const oldest = index.shift();
    if (oldest) removeBackup(oldest);
  }
  writeBackupIndex(index);
  return true;
}

/** 설정 동기화 기준 시각을 사용자별로 분리한다. */
export function settingsUpdatedAtStorageKey(userId: string): string {
  return `bullsnote.supabase.settingsUpdatedAt:${userId}`;
}

const UPSERT_CHUNK_SIZE = 150;

/** 한 upsert 배치에 같은 id가 두 번 실리면 Postgres가 ON CONFLICT 오류를 내므로 마지막 것만 남긴다. */
function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const it of items) map.set(it.id, it);
  return Array.from(map.values());
}

export async function upsertNotes(userId: string, notes: Note[]): Promise<void> {
  if (notes.length === 0) return;
  const client = getSupabaseClient();
  if (!client) return;

  const uniqueNotes = dedupeById(notes);
  for (let i = 0; i < uniqueNotes.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = uniqueNotes.slice(i, i + UPSERT_CHUNK_SIZE).map((n) => ({
      user_id: userId,
      id: n.id,
      data: n,
      updated_at: n.updatedAt || Date.now(),
      deleted: false,
    }));
    const { error } = await client.from('bullsnote_notes').upsert(chunk, { onConflict: 'user_id,id' });
    if (error) throw new Error(formatSupabaseError(error));
  }
}

export async function softDeleteNotes(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const client = getSupabaseClient();
  if (!client) return;

  const now = Date.now();
  const unique = Array.from(new Set(ids));
  for (let i = 0; i < unique.length; i += UPSERT_CHUNK_SIZE) {
    const rows = unique.slice(i, i + UPSERT_CHUNK_SIZE).map((id) => ({
      user_id: userId,
      id,
      data: {},
      updated_at: now,
      deleted: true,
    }));
    const { error } = await client.from('bullsnote_notes').upsert(rows, { onConflict: 'user_id,id' });
    if (error) throw new Error(formatSupabaseError(error));
  }
}

export async function upsertProjects(userId: string, projects: Project[]): Promise<void> {
  if (projects.length === 0) return;
  const client = getSupabaseClient();
  if (!client) return;

  const rows = dedupeById(projects).map((p) => ({
    user_id: userId,
    id: p.id,
    data: p,
    updated_at: p.updatedAt || Date.now(),
    deleted: false,
  }));
  const { error } = await client.from('bullsnote_projects').upsert(rows, { onConflict: 'user_id,id' });
  if (error) throw new Error(formatSupabaseError(error));
}

export async function softDeleteProjects(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const client = getSupabaseClient();
  if (!client) return;

  const now = Date.now();
  const unique = Array.from(new Set(ids));
  for (let i = 0; i < unique.length; i += UPSERT_CHUNK_SIZE) {
    const rows = unique.slice(i, i + UPSERT_CHUNK_SIZE).map((id) => ({
      user_id: userId,
      id,
      data: {},
      updated_at: now,
      deleted: true,
    }));
    const { error } = await client.from('bullsnote_projects').upsert(rows, { onConflict: 'user_id,id' });
    if (error) throw new Error(formatSupabaseError(error));
  }
}

export async function upsertSettings(userId: string, settings: SupabaseSettingsPayload): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;

  const updatedAt = settings.updatedAt || Date.now();
  const { error } = await client.from('bullsnote_settings').upsert(
    {
      user_id: userId,
      data: { ...settings, updatedAt },
      updated_at: updatedAt,
      deleted: false,
    },
    { onConflict: 'user_id' },
  );
  if (error) throw new Error(formatSupabaseError(error));
}

export const SupabaseService = {
  resolveSupabaseConfig,
  saveSupabaseConfig,
  isSupabaseConfigured,
  getSupabaseClient,
  getCurrentUser,
  onAuthStateChange,
  signUpWithEmail,
  resendSignupConfirmation,
  signInWithEmail,
  signInWithMagicLink,
  signInWithGoogle,
  resetPassword,
  signOut,
  formatSupabaseError,
  mergeNotesWithRemote,
  mergeProjectsWithRemote,
  pullAll,
  upsertNotes,
  softDeleteNotes,
  upsertProjects,
  softDeleteProjects,
  upsertSettings,
  fetchAllPages,
  getPendingDeletes,
  addPendingDeletes,
  removePendingDeletes,
  deleteWithRetryQueue,
  flushPendingDeletes,
  maskPendingDeletedRows,
  getLastSyncedUserId,
  setLastSyncedUserId,
  isAccountSwitch,
  settingsUpdatedAtStorageKey,
  setLoggedOutAt,
  getLoggedOutAt,
  clearLoggedOutAt,
  pickItemsCreatedAfter,
  saveAccountSwitchBackup,
};
