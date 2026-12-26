// CONTROLLER: 상태 + 유스케이스 (MVC의 C). View는 이 컨텍스트만 호출.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECTS,
  HISTORY_INTERVAL_MS,
  MAX_HISTORY,
  Note,
  NoteAttachment,
  NoteReminder,
  NoteSnapshot,
  Project,
  ProjectTreeNode,
  buildProjectTree,
  buildTree,
  canSetProjectParent,
  computeNextReminderTime,
  createCommentId,
  createEmptyNote,
  createProjectId,
  getDescendantIds,
  getProjectDescendantIds,
  removeCommentWithReplies,
  TreeNode,
  SortOption,
  compareProjects,
  compareNotesWithOption,
  markAttachmentDeletedInContent,
  TodoStatus,
} from '../model/Note';
import {
  TODO_PROJECT_ID,
  TODO_GROUP_TODO_ID,
  ExtractedChecklistItem,
  CustomTodoStatus,
  BUILTIN_TODO_STATUSES,
  CUSTOM_TODO_STATUSES_STORAGE_KEY,
  createCustomStatusId,
  isBuiltinTodoStatus,
  normalizeCustomTodoStatuses,
  loadCustomTodoStatuses,
  saveCustomTodoStatuses,
  TodoStatusLabels,
  DEFAULT_TODO_STATUS_LABELS,
  TODO_STATUS_LABELS_STORAGE_KEY,
  normalizeTodoStatusLabels,
  loadTodoStatusLabels,
  saveTodoStatusLabels,
  ensureTodoProjectAndGroups,
  createTodoNotes,
  syncTodoStatusToSourceNote,
  syncSourceChecklistToTodoNotes,
  GROUP_ID_TO_STATUS,
  STATUS_TO_GROUP_ID,
  isSystemGroupNote,
  getEffectiveTodoStatus,
} from '../model/TodoService';
import { playChimeSound } from '../model/sound';
import { NoteRepository, dedupeSeedTodos, seedNotes } from '../model/NoteRepository';
import { mergeRemoteWindowNote, parsePopoutParams, removeRemoteWindowNote } from '../model/NoteWindowSync';
import { extractHashtags, extractHashtagsFromText, isBlocksJson, noteBodyText, parseBlocks } from '../model/HashtagService';
import {
  mergeNoteVersions,
  parseNoteFile,
  serializeNoteFile,
  sidecarHistories,
  sidecarProjects,
  swapAssetsToDataUrls,
  swapDataUrlsToAssets,
} from '../model/FileVault';
import type { VaultApi } from '../electron';
import { GoogleDriveConfig, GoogleDriveService, GoogleUserInfo } from '../model/GoogleDriveService';
import { GoogleCalendarService } from '../model/GoogleCalendarService';
import { GoogleTasksService, applyTaskSyncResult, hasLocalTaskChanges } from '../model/GoogleTasksService';
import { PrimarySyncEngine, SupabaseService, SupabaseUserInfo, resolvePrimarySyncEngine } from '../model/SupabaseService';
import {
  SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS,
  SERVER_CURSOR_OVERLAP_MS,
  advanceSyncCursor,
  createMinGapGate,
  loadSyncCursor,
  planPull,
  saveSyncCursor,
} from '../model/SyncCursor';
import { applyRemoteHistory } from '../model/NoteHistorySync';
export { resolvePrimarySyncEngine };
export type { PrimarySyncEngine };
import { hasAnyEncryptedNotes, hasLegacyEncryptedText, recoverEncryptedNotes } from '../model/LegacyDecryptor';
import { parseSearchQuery, searchNotes } from '../model/SearchService';
import { formatDateIso } from '../model/dateUtils';
import { GeminiService } from '../model/GeminiService';
import { appendToDailyMemo, buildDailyNoteBlocks, isDailyNoteProject, writeDailyBriefing } from '../model/DailyNoteService';
import { parseQuickCapture, toTaskParams } from '../model/QuickCaptureParser';
import { buildTaskItems, getTodayBoard } from '../model/TaskQueryService';
import {
  UnreadBadgeState,
  loadUnreadBadgeState,
  saveUnreadBadgeState,
  reconcileUnreadBadgeState,
  markNoteAsReadInState,
  markTaskAsReadInState,
  markAllAsReadInState,
  syncAppBadge,
} from '../model/UnreadBadgeService';
import {
  SeenNotesState,
  loadSeenState,
  saveSeenState,
  isNoteNew,
  markNoteSeen,
  markAllNotesSeen,
} from '../model/NewNoteTracker';
import {
  CustomHoliday,
  SchedulePatchInput,
  buildDueDateMorningReminder,
  buildNewTaskSchedule,
  computeEffectivePlannerMap,
  addCalendarDays,
  getTodayIsoStr,
  loadCustomHolidays,
  resolveTaskSchedulePatch,
  saveCustomHolidays,
  snapToWorkingDay,
  toIsoDateLocal,
} from '../model/PlannerService';

/** 로그인 없이 로컬 저장으로 시작했는지 (다음 실행에도 환영 화면을 건너뜀) */
const LOCAL_MODE_STORAGE_KEY = 'bullsnote.localMode';
const TODO_VIEW_MODE_STORAGE_KEY = 'bullsnote.todoViewMode';
/** Supabase 주기 동기화 간격 (무료 플랜 egress 한도 보호를 위해 60초 → 5분) */
const SUPABASE_AUTO_SYNC_INTERVAL_MS = 5 * 60_000;
/** 포커스·탭 전환·온라인 복귀 등 이벤트 동기화의 최소 간격 */
const SUPABASE_EVENT_SYNC_MIN_GAP_MS = 30_000;
/** 이력 커서 겹침 구간 (서버 시각 기준이라 짧게: 동시 커밋 순서 차이만 보정) */
const SUPABASE_HISTORY_CURSOR_OVERLAP_MS = 60_000;

export type WorkspaceView = 'today' | 'todos' | 'notes';
export type TodoViewMode = 'list' | 'board' | 'timeline';

function loadTodoViewMode(): TodoViewMode {
  try {
    const v = localStorage.getItem(TODO_VIEW_MODE_STORAGE_KEY);
    if (v === 'list' || v === 'board' || v === 'timeline') return v;
  } catch {
    /* ignore */
  }
  return 'list';
}

function getVault(): VaultApi | null {
  return window.bullsNote?.vault ?? null;
}

type Headless = { toBlocks(md: string): Promise<unknown[]>; toMarkdown(contentJson: string): string };
let headlessCache: Headless | null = null;
/** 브라우저 유휴 시간에 콜백 실행 (미지원 환경은 setTimeout 폴백). 취소 함수 반환 */
function runWhenIdle(cb: () => void, timeout = 2000): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(() => cb(), { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(cb, 0);
  return () => window.clearTimeout(id);
}

/** 긴 비동기 루프 중간에 이벤트 루프를 양보해 입력·렌더링이 밀리지 않도록 함 */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function normalizeClipUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.hash = '';
    let out = u.toString();
    if (u.pathname !== '/' && out.endsWith('/')) {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    const noHash = trimmed.split('#')[0];
    return noHash.length > 1 && noHash.endsWith('/') ? noHash.slice(0, -1) : noHash;
  }
}

async function getHeadless(): Promise<Headless> {
  if (headlessCache) return headlessCache;
  const { BlockNoteEditor } = await import('@blocknote/core');
  const editor = BlockNoteEditor.create();
  headlessCache = {
    toBlocks: async (md: string) => {
      try {
        const blocks = await editor.tryParseMarkdownToBlocks(md);
        if (Array.isArray(blocks) && blocks.length > 0) return blocks;
      } catch {
        /* fallthrough */
      }
      return [{ type: 'paragraph', content: md || '' }];
    },
    toMarkdown: (contentJson: string) => {
      try {
        const blocks = parseBlocks(contentJson);
        if (blocks) return editor.blocksToMarkdownLossy(blocks as never);
      } catch {
        /* fallthrough */
      }
      return '';
    },
  };
  return headlessCache;
}

export interface NotesState {
  projects: Project[];
  selectedProjectId: string;
  selectedProject: Project | null;
  notes: Note[];
  /** 레거시 -> 블록 마이그레이션 완료 여부 (완료 전 에디터 렌더 금지) */
  ready: boolean;
  selectedId: string | null;
  selected: Note | null;
  search: string;
  searchTokens: string[];
  searchScope: 'all' | 'current';
  quickFilter: 'all' | 'favorite' | 'pinned' | 'reminder' | 'attachment';
  quickSearchModalOpened: boolean;
  activeTag: string | null;
  selectedDate: string | null;
  showFavoriteOnly: boolean;
  tagCounts: Array<{ tag: string; count: number }>;
  /** 검색/필터 중이면 평탄 리스트, 아니면 트리 */
  tree: TreeNode[];
  flat: Note[];
  isFiltering: boolean;
  vaultMode: boolean;
  vaultPath: string;
  vaultError: string;
  storageError: string;
  /** 현재 편집 중인 노트가 볼트 외부에서 변경되었을 때의 비차단 알림 상태 */
  externalChange: { noteId: string; title: string } | null;
  acceptExternalChange: () => void;
  dismissExternalChange: () => void;
  activeAlarmNote: Note | null;
  /** Google Drive 클라우드 연동 상태 */
  googleConnected: boolean;
  googleConfig: GoogleDriveConfig;
  guestMode: boolean;
  isAuthenticated: boolean;
  /** 주 동기화 엔진 (Supabase 클라우드 > 로컬) */
  primarySyncEngine: PrimarySyncEngine;
  /** Supabase Auth & Cloud Sync 상태 */
  supabaseUser: SupabaseUserInfo | null;
  supabaseConfigured: boolean;
  isSupabaseSyncing: boolean;
  supabaseSyncError: string | null;
  lastSupabaseSyncedAt: number | null;
  supabaseAccountModalOpened: boolean;
  isSyncing: boolean;
  syncError: string | null;
  lastSyncedAt: number | null;
  /** 프로젝트 및 노트 정렬 옵션 */
  projectSortOption: SortOption;
  noteSortOption: SortOption;
  sortedProjects: Project[];
  projectTree: ProjectTreeNode[];
  hasEncryptedNotes: boolean;
  googleSyncModalOpened: boolean;
  geminiModalOpened: boolean;
  geminiModalTab: 'clipboard' | 'prompt' | 'settings';
  /** 플래너(Schedule / 간트 차트) 화면 활성화 여부 */
  plannerViewActive: boolean;
  /** 데스크톱 메인 작업 공간: 오늘 대시보드 / 할일 / 노트 */
  workspaceView: WorkspaceView;
  /** 할일 화면 보기 방식 */
  todoViewMode: TodoViewMode;
  /** 칸반 보드 할일 상태 표시 이름 */
  todoStatusLabels: TodoStatusLabels;
  /** 사용자 추가 할일 상태 목록 */
  customTodoStatuses: CustomTodoStatus[];
  /** 기본 + 사용자 추가 할일 상태 순서 */
  todoStatusOrder: TodoStatus[];
  /** 빠른 입력 창 열림 여부와 처음 채울 텍스트 */
  quickCaptureOpened: boolean;
  quickCaptureInitialText: string;
  /** 사용자 지정 공휴일/휴무일 목록 */
  customHolidays: CustomHoliday[];
  /** 미확인(신규) 노트 ID 집합 */
  unreadNoteIds: Set<string>;
  /** 미확인(신규) 할일 ID 집합 */
  unreadTaskIds: Set<string>;
  /** 미확인 노트 갯수 */
  unreadNoteCount: number;
  /** 미확인 할일 갯수 */
  unreadTaskCount: number;
  /** 전체 미확인 갯수 (노트 + 할일) */
  totalUnreadCount: number;
  /** 새(미확인) 노트/할일 ID 집합 */
  newNoteIds: Set<string>;
  /** 새(미확인) 노트/할일 개수 */
  newNotesCount: number;
  /** 새 항목만 보기 필터 활성화 여부 */
  newOnlyFilter: boolean;
}

export interface NotesActions {
  select(id: string | null): void;
  create(parentId?: string | null): void;
  duplicate(id: string): void;
  remove(id: string): void;
  updateTitle(id: string, title: string): void;
  updateContent(id: string, content: string): void;
  updateColor(id: string, color: string): void;
  setReminder(id: string, reminder: NoteReminder | null): void;
  dismissReminder(id: string): void;
  snoozeReminder(id: string, minutes?: number): void;
  closeAlarmModal(): void;
  togglePin(id: string): void;
  toggleFavorite(id: string): void;
  addComment(noteId: string, content: string, author?: string, parentId?: string | null): void;
  updateComment(noteId: string, commentId: string, content: string): void;
  deleteComment(noteId: string, commentId: string): void;
  toggleCommentResolved(noteId: string, commentId: string): void;
  setParent(id: string, parentId: string | null): void;
  indent(id: string): void;
  outdent(id: string): void;
  restoreHistory(id: string, savedAt: number): void;
  setSearch(v: string): void;
  setSearchScope(scope: 'all' | 'current'): void;
  setQuickFilter(filter: 'all' | 'favorite' | 'pinned' | 'reminder' | 'attachment'): void;
  openQuickSearchModal(): void;
  closeQuickSearchModal(): void;
  setActiveTag(t: string | null): void;
  setSelectedDate(date: string | null): void;
  openOrCreateDailyNote(dateStr?: string): string;
  /** 날짜 노트를 찾거나 계획표 템플릿으로 만든다 (선택·폴더는 그대로) */
  ensureDailyNote(dateStr: string): string;
  /** 실제 오늘 노트의 메모 칸 끝에 줄들을 붙인다 (없으면 만든 뒤) */
  appendToDailyNote(lines: string[]): string;
  /** 그 날짜 노트의 "브리핑" 섹션을 lines 로 바꾼다 (노트가 없으면 만든다). 선택은 바꾸지 않는다 */
  saveDailyBriefing(dateStr: string, lines: string[]): string;
  setShowFavoriteOnly(v: boolean): void;
  exportAll(): void;
  importFromFile(file: File): Promise<void>;
  chooseVault(): Promise<void>;
  resync(): Promise<void>;
  selectProject(id: string): void;
  createProject(name: string, icon?: string, parentId?: string | null): string;
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'icon' | 'parentId'>>): void;
  setProjectParent(id: string, parentId: string | null): { success: boolean; error?: string };
  indentProject(id: string): void;
  outdentProject(id: string): void;
  deleteProject(id: string): void;
  moveNoteToProject(noteId: string, targetProjectId: string): void;
  saveGoogleConfig(config: Partial<GoogleDriveConfig>): void;
  syncWithGoogleDrive(isSilent?: boolean): Promise<void>;
  /** Google Tasks 양방향 동기화 (isSilent=false: 수동 실행, 결과 요약 반환) */
  syncGoogleTasks(isSilent?: boolean): Promise<{ imported: number; pushed: number; error?: string } | null>;
  isTasksSyncing: boolean;
  tasksSyncError: string | null;
  loginGoogle(): Promise<{ success: boolean; error?: string; user?: GoogleUserInfo }>;
  importMobileSyncCode(code: string): Promise<{ success: boolean; error?: string; user?: GoogleUserInfo }>;
  logoutGoogle(): void;
  enterGuestMode(): void;
  /** Supabase Auth & Cloud Sync 액션 */
  saveSupabaseConfig(url: string, anonKey: string): void;
  loginSupabaseEmail(email: string, password: string): Promise<{ success: boolean; error?: string }>;
  signUpSupabaseEmail(
    email: string,
    password: string,
    name?: string,
  ): Promise<{ success: boolean; needsEmailConfirmation?: boolean; alreadyRegistered?: boolean; error?: string }>;
  resendSupabaseConfirmation(email: string): Promise<{ success: boolean; error?: string }>;
  loginSupabaseMagicLink(email: string): Promise<{ success: boolean; error?: string }>;
  loginSupabaseGoogle(): Promise<{ success: boolean; error?: string }>;
  logoutSupabase(): Promise<void>;
  syncSupabaseNow(isSilent?: boolean): Promise<void>;
  openSupabaseAccountModal(): void;
  closeSupabaseAccountModal(): void;
  setProjectSortOption(opt: SortOption): void;
  setNoteSortOption(opt: SortOption): void;
  /** 기존 암호화된 노트 평문 복구 */
  decryptAllLegacyNotes(password: string): Promise<{ success: boolean; count: number }>;
  /** Google Drive 모달 및 첨부파일 액션 */
  openGoogleSyncModal(): void;
  closeGoogleSyncModal(): void;
  addAttachment(noteId: string, attachment: NoteAttachment): void;
  removeAttachment(noteId: string, attachmentId: string): Promise<void>;
  /** Gemini AI 액션 */
  openGeminiModal(tab?: 'clipboard' | 'prompt' | 'settings'): void;
  closeGeminiModal(): void;
  createNoteFromGemini(params: { title?: string; markdown: string; prompt?: string }): Promise<string>;
  /** 빠른 입력 노트: 현재 폴더(할일 화면이면 첫 일반 폴더)에 제목·본문 마크다운으로 만든다 */
  createQuickNote(params: { title: string; markdown: string }): Promise<string>;
  createNoteFromClipboard(): Promise<{ success: boolean; noteId?: string; error?: string }>;
  /** 할일 관리 액션 */
  createTodosFromChecklist(
    sourceNote: Note,
    items: ExtractedChecklistItem[]
  ): { createdCount: number; updatedCount: number; duplicateCount: number };
  changeTodoStatus(todoNoteId: string, newStatus: TodoStatus, moveToGroupRoot?: boolean): void;
  /** 플래너(Schedule) 액션 */
  openPlannerView(): void;
  closePlannerView(): void;
  openToday(): void;
  openTodos(mode?: TodoViewMode): void;
  setTodoViewMode(mode: TodoViewMode): void;
  renameTodoStatus(status: TodoStatus, label: string): void;
  resetTodoStatusLabels(): void;
  addCustomTodoStatus(label: string): TodoStatus | null;
  deleteCustomTodoStatus(status: TodoStatus): void;
  /** 노트 화면으로 전환하며 해당 노트를 연다 (검색 결과·출처 노트 링크 등) */
  openNote(id: string): void;
  /** 독립 창에서 노트를 연다 */
  openNoteInNewWindow(noteId: string): void;
  openQuickCapture(initialText?: string): void;
  closeQuickCapture(): void;
  markNoteAsRead(id: string): void;
  markTaskAsRead(id: string): void;
  markAllAsRead(): void;
  setNewOnlyFilter(v: boolean): void;
  toggleNewOnlyFilter(): void;
  markNoteAsSeen(id: string): void;
  markAllNewAsSeen(): void;
  updateTaskSchedule(
    noteId: string,
    patch: SchedulePatchInput,
    options?: { autoReminder?: boolean }
  ): void;
  createPlannerTask(params: {
    id?: string;
    title: string;
    parentId?: string | null;
    status?: TodoStatus;
    startDate?: string;
    durationDays?: number;
    dueDate?: string;
    useWorkingDays?: boolean;
    color?: string;
    /** 지정 시 마감일 09:00 자동 알림 대신 이 시각(ms)에 알림 */
    reminderAt?: number | null;
    /** 본문 첫 문단 텍스트 (메모·#태그) */
    memo?: string;
    tags?: string[];
    /** true면 시작일·마감일 없이 만든다 (날짜 없는 할일) */
    withoutSchedule?: boolean;
    /** false면 만든 뒤 선택하지 않는다 (빠른 입력: 지금 보던 노트를 그대로 유지) */
    select?: boolean;
  }): string;
  /** 로그인 없이 이 기기에 저장하며 시작 (다음 실행에도 유지, 할일이 없으면 예시 할일 생성) */
  startLocal(): void;
  addCustomHoliday(date: string, name: string): void;
  removeCustomHoliday(date: string): void;
}

const Ctx = createContext<(NotesState & NotesActions) | null>(null);

function sortNotes(a: Note, b: Note): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return b.updatedAt - a.updatedAt;
}

/** 히스토리 스냅샷에서 대용량 인라인 Base64 이미지를 제거해 저장 용량 폭증을 방지 */
function stripInlineDataImagesForHistory(content: string): string {
  if (!content || !content.includes('data:image/')) return content;
  return content.replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/g, '[inline-image]');
}

/** 변경 전 상태를 히스토리에 push (스로틀 + 상한) */
function withHistory(note: Note, force = false): Note {
  const now = Date.now();
  const last = note.history[0];
  if (!force && last && now - last.savedAt < HISTORY_INTERVAL_MS) return note;
  const snap: NoteSnapshot = {
    title: note.title,
    content: stripInlineDataImagesForHistory(note.content),
    tags: note.tags,
    savedAt: now,
  };
  return { ...note, history: [snap, ...note.history].slice(0, MAX_HISTORY) };
}

/** MCP 서버가 Markdown 으로 남긴 스냅샷을 앱의 블록 JSON 형식으로 변환 (비교·복원이 앱 스냅샷과 똑같이 동작하도록) */
async function normalizeHistory(history: NoteSnapshot[] | undefined, headless: Headless): Promise<NoteSnapshot[]> {
  return Promise.all(
    (history ?? []).map(async (h) =>
      typeof h.content !== 'string' || !h.content || isBlocksJson(h.content)
        ? h
        : { ...h, content: JSON.stringify(await headless.toBlocks(h.content)) },
    ),
  );
}

const MAX_WINDOW_SYNCED = 500;

export function NotesProvider({ children }: { children: React.ReactNode }) {
  const { isPopout: isPopoutWindow, noteId: popoutNoteId } = useMemo(
    () => parsePopoutParams(typeof window !== 'undefined' ? window.location.search : ''),
    [],
  );
  const senderIdRef = useRef(
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
  );
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  const broadcastNoteUpsert = useCallback((note: Note) => {
    try {
      syncChannelRef.current?.postMessage({
        type: 'note-upsert',
        note,
        senderId: senderIdRef.current,
      });
    } catch {
      /* ignore */
    }
  }, []);

  const broadcastNoteDelete = useCallback((noteId: string) => {
    try {
      syncChannelRef.current?.postMessage({
        type: 'note-delete',
        noteId,
        senderId: senderIdRef.current,
      });
    } catch {
      /* ignore */
    }
  }, []);

  const [projects, setProjects] = useState<Project[]>(() => {
    const list = NoteRepository.loadProjects();
    const loadedNotes = NoteRepository.load();
    const { projects: ensured } = ensureTodoProjectAndGroups(list, loadedNotes);
    return ensured;
  });
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => {
    const list = NoteRepository.loadProjects();
    const regular = list.filter((p) => p.id !== TODO_PROJECT_ID);
    return regular[0]?.id ?? list[0]?.id ?? DEFAULT_PROJECT_ID;
  });

  const [notes, setNotes] = useState<Note[]>(() => {
    let loaded = NoteRepository.load();
    if (loaded.length === 0) {
      loaded = seedNotes();
    }
    const currentProjects = NoteRepository.loadProjects();
    const { notes: ensured } = ensureTodoProjectAndGroups(currentProjects, loaded);
    return ensured.sort(sortNotes);
  });

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const initialProjNotes = notes.filter(
      (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectId,
    );
    return initialProjNotes[0]?.id ?? null;
  });

  // 최신 상태를 비동기 리스너에서 참조하기 위한 Ref
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const selectedProjectIdRef = useRef(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;

  const [ready, setReady] = useState(false);
  const [vaultPath, setVaultPath] = useState('');
  const [vaultError, setVaultError] = useState('');
  const [storageError, setStorageError] = useState('');
  const [externalChange, setExternalChange] = useState<{ noteId: string; title: string } | null>(null);
  const externalApplyRef = useRef<(() => void) | null>(null);
  const [vaultGen, setVaultGen] = useState(0);
  const vaultInitGenRef = useRef(-1);
  const [search, setSearch] = useState('');
  const [searchScope, setSearchScopeState] = useState<'all' | 'current'>(() => {
    try {
      const saved = localStorage.getItem('bullsnote.search.scope');
      if (saved === 'all' || saved === 'current') return saved;
    } catch {}
    return 'all';
  });
  const [quickFilter, setQuickFilter] = useState<'all' | 'favorite' | 'pinned' | 'reminder' | 'attachment'>('all');
  const [quickSearchModalOpened, setQuickSearchModalOpened] = useState(false);

  const setSearchScope = useCallback((scope: 'all' | 'current') => {
    setSearchScopeState(scope);
    try {
      localStorage.setItem('bullsnote.search.scope', scope);
    } catch {}
  }, []);

  const openQuickSearchModal = useCallback(() => setQuickSearchModalOpened(true), []);
  const closeQuickSearchModal = useCallback(() => setQuickSearchModalOpened(false), []);

  const searchTokens = useMemo(() => parseSearchQuery(search).tokens, [search]);

  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [unreadBadgeState, setUnreadBadgeState] = useState<UnreadBadgeState>(() => loadUnreadBadgeState());
  const [seenState, setSeenState] = useState<SeenNotesState>(() => loadSeenState());
  const [newOnlyFilter, setNewOnlyFilter] = useState(false);

  const toggleNewOnlyFilter = useCallback(() => {
    setNewOnlyFilter((v) => !v);
  }, []);

  const unreadNoteIds = useMemo(
    () => new Set(unreadBadgeState.unreadNoteIds),
    [unreadBadgeState.unreadNoteIds],
  );
  const unreadTaskIds = useMemo(
    () => new Set(unreadBadgeState.unreadTaskIds),
    [unreadBadgeState.unreadTaskIds],
  );
  const unreadNoteCount = unreadBadgeState.unreadNoteIds.length;
  const unreadTaskCount = unreadBadgeState.unreadTaskIds.length;
  const totalUnreadCount = unreadNoteCount + unreadTaskCount;

  const markNoteAsRead = useCallback((id: string) => {
    if (!id) return;
    setUnreadBadgeState((prev) => {
      const next = markNoteAsReadInState(prev, id);
      if (next !== prev) saveUnreadBadgeState(next);
      return next;
    });
  }, []);

  const markTaskAsRead = useCallback((id: string) => {
    if (!id) return;
    setUnreadBadgeState((prev) => {
      const next = markTaskAsReadInState(prev, id);
      if (next !== prev) saveUnreadBadgeState(next);
      return next;
    });
  }, []);

  const markNoteAsSeen = useCallback(
    (id: string) => {
      if (!id) return;
      markNoteAsRead(id);
      markTaskAsRead(id);
      setSeenState((prev) => {
        const target = notesRef.current.find((n) => n.id === id);
        const prevSeenAt = prev.seenIds[id];
        const needsUpdate = target
          ? target.updatedAt > (prevSeenAt ?? 0) || isNoteNew(target, prev)
          : prevSeenAt === undefined;
        if (!needsUpdate) return prev;
        const ts = target ? Math.max(Date.now(), target.updatedAt) : Date.now();
        const next = markNoteSeen(prev, id, ts);
        saveSeenState(next);
        return next;
      });
    },
    [markNoteAsRead, markTaskAsRead],
  );

  const newNoteIds = useMemo(() => {
    const set = new Set<string>([...unreadNoteIds, ...unreadTaskIds]);
    for (const n of notes) {
      if (isNoteNew(n, seenState)) {
        set.add(n.id);
      }
    }
    return set;
  }, [notes, seenState, unreadNoteIds, unreadTaskIds]);

  const newNotesCount = newNoteIds.size;

  const markAllAsRead = useCallback(() => {
    setUnreadBadgeState((prev) => {
      const next = markAllAsReadInState(prev);
      if (next !== prev) saveUnreadBadgeState(next);
      return next;
    });
    setSeenState(() => {
      const next = markAllNotesSeen();
      saveSeenState(next);
      return next;
    });
  }, []);

  const markAllNewAsSeen = useCallback(() => {
    markAllAsRead();
  }, [markAllAsRead]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [showFavoriteOnly, setShowFavoriteOnly] = useState(false);
  // 앱을 열면 오늘 대시보드부터 (스펙 1장 성공 기준)
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('today');
  const [todoViewMode, setTodoViewModeState] = useState<TodoViewMode>(loadTodoViewMode);
  const [todoStatusLabels, setTodoStatusLabels] = useState<TodoStatusLabels>(() => loadTodoStatusLabels());
  const [customTodoStatuses, setCustomTodoStatuses] = useState<CustomTodoStatus[]>(() => loadCustomTodoStatuses());
  const todoStatusOrder = useMemo<TodoStatus[]>(
    () => [...BUILTIN_TODO_STATUSES, ...customTodoStatuses.map((s) => s.id)],
    [customTodoStatuses]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key === TODO_STATUS_LABELS_STORAGE_KEY) {
        if (!e.newValue) {
          setTodoStatusLabels({ ...DEFAULT_TODO_STATUS_LABELS });
          return;
        }
        try {
          setTodoStatusLabels(normalizeTodoStatusLabels(JSON.parse(e.newValue)));
        } catch {
          setTodoStatusLabels({ ...DEFAULT_TODO_STATUS_LABELS });
        }
      } else if (e.key === CUSTOM_TODO_STATUSES_STORAGE_KEY) {
        if (!e.newValue) {
          setCustomTodoStatuses([]);
          return;
        }
        try {
          setCustomTodoStatuses(normalizeCustomTodoStatuses(JSON.parse(e.newValue)));
        } catch {
          setCustomTodoStatuses([]);
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const renameTodoStatus = useCallback((status: TodoStatus, label: string) => {
    const trimmed = label.trim().slice(0, 24);
    if (!trimmed) return;
    setTodoStatusLabels((prev) => {
      if (prev[status] === trimmed) return prev;
      const next: TodoStatusLabels = { ...prev, [status]: trimmed };
      saveTodoStatusLabels(next);
      return next;
    });
  }, []);

  const resetTodoStatusLabels = useCallback(() => {
    setTodoStatusLabels((prev) => {
      const next: TodoStatusLabels = { ...DEFAULT_TODO_STATUS_LABELS };
      for (const [k, v] of Object.entries(prev)) {
        if (!isBuiltinTodoStatus(k) && typeof v === 'string' && v.trim()) {
          next[k] = v;
        }
      }
      saveTodoStatusLabels(next);
      return next;
    });
  }, []);

  const addCustomTodoStatus = useCallback((label: string): TodoStatus | null => {
    const trimmed = label.trim().slice(0, 24);
    if (!trimmed) return null;
    const id = createCustomStatusId();
    const newStatus: CustomTodoStatus = { id, label: trimmed, color: 'violet' };
    setCustomTodoStatuses((prev) => {
      const next = [...prev, newStatus];
      saveCustomTodoStatuses(next);
      return next;
    });
    setTodoStatusLabels((prev) => {
      const next: TodoStatusLabels = { ...prev, [id]: trimmed };
      saveTodoStatusLabels(next);
      return next;
    });
    return id;
  }, []);
  /** 기존 플래너 화면 = 할일 화면의 타임라인 보기 (모바일·기존 호출부 호환용 파생값) */
  const plannerViewActive = workspaceView === 'todos' && todoViewMode === 'timeline';
  const [quickCaptureOpened, setQuickCaptureOpened] = useState(false);
  const [quickCaptureInitialText, setQuickCaptureInitialText] = useState('');
  const [customHolidays, setCustomHolidays] = useState<CustomHoliday[]>(() => loadCustomHolidays());
  const customHolidaysRef = useRef(customHolidays);
  customHolidaysRef.current = customHolidays;
  const [activeAlarmNote, setActiveAlarmNote] = useState<Note | null>(null);
  const triggeredAlarmsRef = useRef<Set<string>>(new Set());

  // localStorage 모드 영속화 추적 (디바운스, 순번 토큰, 즉시 flush)
  const localSaveSeqRef = useRef(0);
  const localSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLocalSavePendingRef = useRef(false);
  const flushLocalSaveRef = useRef<(() => Promise<void>) | null>(null);

  // Google Drive 클라우드 연동 상태
  const [googleConfig, setGoogleConfigState] = useState<GoogleDriveConfig>(() => GoogleDriveService.getConfig());
  const [isSyncing, setIsSyncing] = useState(false);
  const isSyncingRef = useRef(false);
  const syncWithGoogleDriveRef = useRef<(isSilent?: boolean) => Promise<void>>(() => Promise.resolve());
  const [syncError, setSyncError] = useState<string | null>(null);
  const [guestMode, setGuestMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LOCAL_MODE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const googleConnected = GoogleDriveService.isConnected();

  // Supabase Auth & Cloud Sync 상태
  const [supabaseUser, setSupabaseUser] = useState<SupabaseUserInfo | null>(null);
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(() => SupabaseService.isSupabaseConfigured());
  const [isSupabaseSyncing, setIsSupabaseSyncing] = useState(false);
  const [supabaseSyncError, setSupabaseSyncError] = useState<string | null>(null);
  const [lastSupabaseSyncedAt, setLastSupabaseSyncedAt] = useState<number | null>(null);
  const [supabaseAccountModalOpened, setSupabaseAccountModalOpened] = useState(false);
  const openSupabaseAccountModal = useCallback(() => setSupabaseAccountModalOpened(true), []);
  const closeSupabaseAccountModal = useCallback(() => setSupabaseAccountModalOpened(false), []);
  const supabaseUserRef = useRef<SupabaseUserInfo | null>(null);
  supabaseUserRef.current = supabaseUser;
  const isSupabaseSyncingRef = useRef(false);
  const isApplyingSupabaseRemoteRef = useRef(false);
  const lastPushedNotesMapRef = useRef<Map<string, number>>(new Map());
  const lastPushedProjectsMapRef = useRef<Map<string, number>>(new Map());
  const lastPushedSettingsHashRef = useRef<string>('');
  const isAuthenticated = Boolean(supabaseUser) || guestMode || googleConnected;
  const primarySyncEngine = useMemo(
    () => resolvePrimarySyncEngine(supabaseUser, googleConfig.enabled),
    [supabaseUser, googleConfig.enabled],
  );

  // 프로젝트 및 노트 정렬 상태 (localStorage 영구 보존)
  const [projectSortOption, setProjectSortOptionState] = useState<SortOption>(() => {
    try {
      const saved = localStorage.getItem('bullsnote.sort.projects');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed.field === 'string') return parsed;
      }
    } catch {}
    return { field: 'none', order: 'asc' };
  });

  const [noteSortOption, setNoteSortOptionState] = useState<SortOption>(() => {
    try {
      const saved = localStorage.getItem('bullsnote.sort.notes');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed.field === 'string') return parsed;
      }
    } catch {}
    return { field: 'none', order: 'desc' };
  });

  const setProjectSortOption = useCallback((opt: SortOption) => {
    setProjectSortOptionState(opt);
    try {
      localStorage.setItem('bullsnote.sort.projects', JSON.stringify(opt));
    } catch {}
  }, []);

  const setNoteSortOption = useCallback((opt: SortOption) => {
    setNoteSortOptionState(opt);
    try {
      localStorage.setItem('bullsnote.sort.notes', JSON.stringify(opt));
    } catch {}
  }, []);

  const sortedProjects = useMemo(() => {
    if (projectSortOption.field === 'none') return projects;
    return [...projects].sort((a, b) => compareProjects(a, b, projectSortOption));
  }, [projects, projectSortOption]);

  const projectTree = useMemo(() => {
    const regular = projects.filter((p) => p.id !== TODO_PROJECT_ID);
    const sortFn =
      projectSortOption.field === 'none'
        ? undefined
        : (a: Project, b: Project) => compareProjects(a, b, projectSortOption);
    return buildProjectTree(regular, sortFn);
  }, [projects, projectSortOption]);

  const noteComparator = useCallback(
    (a: Note, b: Note) => compareNotesWithOption(a, b, noteSortOption),
    [noteSortOption],
  );

  // 주기적으로 알람 감지 (5초 주기) — 독립 창에서는 중복 알람 방지
  useEffect(() => {
    if (!ready || isPopoutWindow) return;

    const checkAlarms = () => {
      const now = Date.now();
      for (const n of notes) {
        if (!n.reminder || n.reminder.dismissed) continue;
        const triggerTime = n.reminder.snoozedUntil ?? n.reminder.targetAt;
        if (triggerTime <= now) {
          const alarmKey = `${n.id}-${triggerTime}`;
          if (!triggeredAlarmsRef.current.has(alarmKey)) {
            triggeredAlarmsRef.current.add(alarmKey);
            playChimeSound();
            const notifApi = window.bullsNote?.notification;
            if (notifApi?.show) {
              const snippet = noteBodyText(n.content).slice(0, 100);
              notifApi.show({
                title: `🔔 [BullsNote 알람] ${n.title || '제목 없음'}`,
                body: snippet || '설정된 알람 시각이 되었습니다.',
                noteId: n.id,
              });
            }
            setActiveAlarmNote(n);
            break;
          }
        }
      }
    };

    checkAlarms();
    const interval = setInterval(checkAlarms, 5000);
    return () => clearInterval(interval);
  }, [notes, ready]);

  // OS 시스템 알림 또는 내부 링크 클릭 시 해당 노트로 이동
  useEffect(() => {
    const handleCustomNav = (e: Event) => {
      const customEvent = e as CustomEvent<{ noteId: string }>;
      if (customEvent.detail?.noteId) {
        setSelectedId(customEvent.detail.noteId);
      }
    };
    window.addEventListener('bullsnote:navigate-note', handleCustomNav);

    const notifApi = window.bullsNote?.notification;
    let notifCleanup: (() => void) | undefined;
    if (notifApi?.onOpenNote) {
      notifCleanup = notifApi.onOpenNote((targetId) => {
        setSelectedId(targetId);
        setActiveAlarmNote((cur) => (cur?.id === targetId ? null : cur));
      });
    }

    return () => {
      window.removeEventListener('bullsnote:navigate-note', handleCustomNav);
      if (notifCleanup) notifCleanup();
    };
  }, []);

  const vaultMode = getVault() !== null;
  // 파일 기준 동기화 추적
  const lastSavedRef = useRef(new Map<string, string>());
  const lastWrittenRef = useRef(new Map<string, number>());
  /** 다른 창에서 받은 버전의 updatedAt (노트별 최근 MAX_WINDOW_SYNCED개) */
  const windowSyncedAtRef = useRef(new Map<string, Set<number>>());
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSavePendingRef = useRef(false);
  const flushSaveRef = useRef<(() => Promise<void>) | null>(null);
  /** 마지막으로 직렬화·저장을 마친 노트 객체 (불변 상태이므로 참조가 같으면 변경 없음) */
  const lastProcessedNoteRef = useRef(new Map<string, Note>());
  /** 마지막으로 기록한 sidecar 입력 (projects 및 노트별 history 참조) */
  const lastSidecarRef = useRef<{ projects: unknown; histories: Map<string, unknown> } | null>(null);
  /** 볼트 저장 직렬화 체인 (저장 작업이 겹쳐 실행되지 않도록) */
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  // 창 간 실시간 동기화 (BroadcastChannel)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('bullsnote-sync-v1');
    syncChannelRef.current = channel;
    const mySenderId = senderIdRef.current;

    channel.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.senderId === mySenderId) return;

      if (data.type === 'note-upsert' && data.note) {
        const incoming = data.note as Note;
        setNotes((prev) => {
          const merged = mergeRemoteWindowNote(prev, incoming);
          if (!merged.changed || !merged.appliedNote) return prev;
          lastProcessedNoteRef.current.set(incoming.id, merged.appliedNote);
          lastWrittenRef.current.set(incoming.id, Date.now() + 5000);
          const synced = windowSyncedAtRef.current.get(incoming.id) ?? new Set<number>();
          synced.add(incoming.updatedAt);
          if (synced.size > MAX_WINDOW_SYNCED) synced.delete(synced.values().next().value!);
          windowSyncedAtRef.current.set(incoming.id, synced);
          return merged.notes;
        });
        setExternalChange((cur) => (cur?.noteId === incoming.id ? null : cur));
      } else if (data.type === 'note-delete' && typeof data.noteId === 'string') {
        const deletedId = data.noteId;
        setNotes((prev) => {
          const res = removeRemoteWindowNote(prev, deletedId);
          return res.changed ? res.notes : prev;
        });
        lastProcessedNoteRef.current.delete(deletedId);
        lastSavedRef.current.delete(deletedId);
        lastWrittenRef.current.delete(deletedId);
      }
    };

    return () => {
      syncChannelRef.current = null;
      channel.close();
    };
  }, []);

  // 독립 창(popout) 모드: ready 완료 시 대상 노트를 selectedId로 고정
  useEffect(() => {
    if (!ready || !isPopoutWindow || !popoutNoteId) return;
    setSelectedId(popoutNoteId);
    const target = notesRef.current.find((n) => n.id === popoutNoteId);
    if (target) {
      setSelectedProjectId(target.projectId || DEFAULT_PROJECT_ID);
    }
  }, [ready, isPopoutWindow, popoutNoteId]);

  const doLocalSave = useCallback(
    async (currentNotes: Note[], seq: number) => {
      isLocalSavePendingRef.current = false;
      try {
        const res = await NoteRepository.saveAsync(currentNotes);
        if (seq === localSaveSeqRef.current) {
          if (res.success) {
            setStorageError('');
          } else {
            setStorageError(res.error || '저장소 저장 실패');
          }
        }
      } catch (err) {
        if (seq === localSaveSeqRef.current) {
          const msg = `저장 실패: ${err instanceof Error ? err.message : String(err)}`;
          setStorageError(msg);
        }
      }
    },
    [],
  );

  // 브라우저 저장소(IndexedDB) 모드: 디바운스(800ms) 및 순번 토큰을 적용하여 영속화
  useEffect(() => {
    if (vaultMode || !ready) return;

    localSaveSeqRef.current += 1;
    const currentSeq = localSaveSeqRef.current;
    isLocalSavePendingRef.current = true;

    const runSave = () => doLocalSave(notes, currentSeq);
    flushLocalSaveRef.current = runSave;

    if (localSaveTimerRef.current) {
      clearTimeout(localSaveTimerRef.current);
    }
    // 전체 노트 JSON 직렬화 + 비동기 IndexedDB 기록을 입력이 잠잠해진 뒤(800ms) 유휴 시간에 실행해 타이핑 중 끊김(ANR)을 줄임
    let cancelIdle: (() => void) | null = null;
    localSaveTimerRef.current = setTimeout(() => {
      cancelIdle = runWhenIdle(() => void runSave(), 2000);
    }, 800);

    return () => {
      if (localSaveTimerRef.current) {
        clearTimeout(localSaveTimerRef.current);
      }
      if (cancelIdle) cancelIdle();
    };
  }, [notes, vaultMode, ready, doLocalSave]);

  useEffect(() => {
    if (vaultMode || !ready) return;
    void NoteRepository.saveProjectsAsync(projects);
  }, [projects, vaultMode, ready]);

  // 브라우저 저장소(IndexedDB) 모드: 초기 로드 + localStorage 마이그레이션 + 레거시 HTML->블록 마이그레이션
  const migratedRef = useRef(false);
  useEffect(() => {
    if (vaultMode || migratedRef.current) return;
    migratedRef.current = true;
    (async () => {
      try {
        const { notes: idbNotes, projects: idbProjects } = await NoteRepository.initAsync();
        const baseNotes = dedupeSeedTodos(idbNotes.length > 0 ? idbNotes : seedNotes()).notes;
        const { projects: ensuredProjects, notes: ensuredNotes } = ensureTodoProjectAndGroups(idbProjects, baseNotes);
        setProjects(ensuredProjects);

        const needsMigration = ensuredNotes.some(
          (n) => !isBlocksJson(n.content) && !hasLegacyEncryptedText(n.content),
        );
        let finalNotes = ensuredNotes;
        if (needsMigration) {
          const headless = await getHeadless();
          finalNotes = await Promise.all(
            ensuredNotes.map(async (n) => {
              if (isBlocksJson(n.content) || hasLegacyEncryptedText(n.content)) return n;
              const blocks = await headless.toBlocks(n.content);
              const content = JSON.stringify(blocks);
              return { ...n, content, tags: extractHashtags(n.title, content) };
            }),
          );
          await NoteRepository.saveAsync(finalNotes);
        }

        const sortedNotes = finalNotes.sort(sortNotes);
        setNotes(sortedNotes);
        setSelectedProjectId((prevProj) => {
          if (ensuredProjects.some((p) => p.id === prevProj)) return prevProj;
          const regular = ensuredProjects.filter((p) => p.id !== TODO_PROJECT_ID);
          return regular[0]?.id ?? ensuredProjects[0]?.id ?? DEFAULT_PROJECT_ID;
        });
        setSelectedId((prev) => {
          if (prev && !isSystemGroupNote(prev) && sortedNotes.some((n) => n.id === prev)) return prev;
          const projNotes = sortedNotes.filter(
            (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectIdRef.current,
          );
          return projNotes[0]?.id ?? null;
        });
      } catch {
        /* 파서/초기화 실패 시 기존 상태 유지 */
      } finally {
        setReady(true);
      }
    })();
  }, [vaultMode]);

  // 파일 볼트 모드: 초기 로드 (파일 우선, localStorage는 1회 이관)
  useEffect(() => {
    if (!vaultMode || vaultInitGenRef.current === vaultGen) return;
    vaultInitGenRef.current = vaultGen;
    lastProcessedNoteRef.current.clear();
    lastSidecarRef.current = null;
    (async () => {
      const vault = getVault()!;
      try {
        const vp = await vault.getPath();
        setVaultPath(vp);
        const headless = await getHeadless();
        const { files } = await vault.list();
        const sidecar = await vault.readSidecar();
        const histories = sidecarHistories(sidecar);
        const rawProjects = sidecarProjects(sidecar);
        const { projects: loadedProjects } = ensureTodoProjectAndGroups(rawProjects, []);
        setProjects(loadedProjects);
        setSelectedProjectId((prev) =>
          loadedProjects.some((p) => p.id === prev) ? prev : loadedProjects[0]?.id ?? DEFAULT_PROJECT_ID,
        );

        if (files.length === 0 && !sidecar.migratedLs) {
          let current = NoteRepository.load();
          if (current.length === 0) current = seedNotes();
          const migratedRaw = await Promise.all(
            current.map(async (n) => {
              const contentJson = isBlocksJson(n.content)
                ? n.content
                : JSON.stringify(await headless.toBlocks(n.content));
              return { ...n, content: contentJson, tags: extractHashtags(n.title, contentJson) };
            }),
          );
          const { notes: migrated } = ensureTodoProjectAndGroups(loadedProjects, migratedRaw);
          for (const n of migrated) {
            const body = await swapDataUrlsToAssets(
              headless.toMarkdown(n.content),
              n.id,
              (name, b64) => vault.writeAsset(name, b64),
            );
            const text = serializeNoteFile(n, body);
            await vault.write(n.id, text);
            lastSavedRef.current.set(n.id, text);
          }
          await vault.writeSidecar({
            migratedLs: true,
            projects: loadedProjects,
            histories: Object.fromEntries(migrated.map((n) => [n.id, n.history])),
          });
          const sortedMigrated = migrated.sort(sortNotes);
          lastProcessedNoteRef.current = new Map(sortedMigrated.map((n) => [n.id, n]));
          setNotes(sortedMigrated);
          setSelectedId((prev) => {
            if (prev && !isSystemGroupNote(prev) && sortedMigrated.some((n) => n.id === prev)) return prev;
            const projNotes = sortedMigrated.filter(
              (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectIdRef.current,
            );
            return projNotes[0]?.id ?? null;
          });
        } else {
          const loadedRaw: Note[] = [];
          for (const f of files) {
            try {
              const text = await vault.read(f.id);
              if (text == null) continue;
              const parsed = parseNoteFile(f.id, text);
              if (!parsed) continue;
              const withUrls = await swapAssetsToDataUrls(parsed.body, (name) => vault.readAsset(name));
              const blocks = await headless.toBlocks(withUrls);
              const content = JSON.stringify(blocks);
              loadedRaw.push({
                id: parsed.id,
                title: parsed.title,
                projectId: parsed.projectId,
                color: parsed.color || 'blue',
                reminder: parsed.reminder || null,
                content,
                tags: extractHashtags(parsed.title, content),
                pinned: parsed.pinned,
                favorite: parsed.favorite,
                parentId: parsed.parentId,
                attachments: parsed.attachments,
                comments: parsed.comments,
                todoMeta: parsed.todoMeta,
                systemGroupType: parsed.systemGroupType,
                syncedAt: GoogleDriveService.getNoteSyncedAt(parsed.id) ?? undefined,
                history: await normalizeHistory(histories[parsed.id], headless),
                createdAt: parsed.createdAt,
                updatedAt: parsed.updatedAt,
              });
              lastSavedRef.current.set(f.id, text);
              lastWrittenRef.current.set(f.id, f.mtimeMs);
            } catch {
              /* 손상 파일 건너뜀 */
            }
          }
          const { notes: loaded } = ensureTodoProjectAndGroups(loadedProjects, loadedRaw);
          const sortedLoaded = loaded.sort(sortNotes);
          // 파일에서 그대로 읽은(보정되지 않은) 노트는 이미 디스크와 동일하므로 첫 저장 시 재직렬화 생략
          const fromDisk = new Set<Note>(loadedRaw);
          lastProcessedNoteRef.current = new Map(
            sortedLoaded.filter((n) => fromDisk.has(n)).map((n) => [n.id, n]),
          );
          setNotes(sortedLoaded);
          setSelectedId((prev) => {
            if (prev && !isSystemGroupNote(prev) && sortedLoaded.some((n) => n.id === prev)) return prev;
            const projNotes = sortedLoaded.filter(
              (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectIdRef.current,
            );
            return projNotes[0]?.id ?? null;
          });
        }
      } catch (e) {
        setVaultError(`볼트를 열 수 없습니다: ${e instanceof Error ? e.message : e}`);
        const loaded = NoteRepository.load();
        const finalNotes = loaded.length > 0 ? loaded : seedNotes();
        const sortedFinal = finalNotes.sort(sortNotes);
        setNotes(sortedFinal);
        setSelectedId((prev) => {
          if (prev && !isSystemGroupNote(prev)) return prev;
          const projNotes = sortedFinal.filter(
            (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectIdRef.current,
          );
          return projNotes[0]?.id ?? null;
        });
      } finally {
        setReady(true);
      }
    })();
  }, [vaultMode, vaultGen]);

  // 파일 볼트 모드: 변경분 디바운스 저장 + 삭제 반영 + 프로젝트 & 히스토리 sidecar
  useEffect(() => {
    if (!vaultMode || !ready) return;
    isSavePendingRef.current = true;

    /**
     * 저장 직전에, 이 창이 아직 모르는 외부 수정(MCP 등)이 디스크에 있으면 합친다. 없으면 null.
     * 같은 글을 양쪽에서 바꿨으면 입력 중이던 내용을 남기고, 외부 버전은 노트 기록에 넣는다.
     */
    const mergeUnseenExternalEdit = async (vault: VaultApi, headless: Headless, note: Note, mineText: string) => {
      const knownText = lastSavedRef.current.get(note.id);
      if (knownText === undefined) return null;
      const diskText = await vault.read(note.id);
      if (diskText == null || diskText === knownText) return null;
      const base = parseNoteFile(note.id, knownText);
      const disk = parseNoteFile(note.id, diskText);
      const mine = parseNoteFile(note.id, mineText);
      if (!base || !disk || !mine) return null;
      // 다른 BullsNote 창이 저장한 버전은 창 간 동기화로 이미 메모리에 반영돼 있다
      if (windowSyncedAtRef.current.get(note.id)?.has(disk.updatedAt)) return null;

      // mine 은 앱이 다시 쓴 Markdown 이므로 표기 차이(- 와 * 목록 등)를 본문 변경으로 보지 않도록 같은 변환을 거친다
      const rewrite = async (md: string) => headless.toMarkdown(JSON.stringify(await headless.toBlocks(md)));
      base.body = await rewrite(base.body);
      disk.body = await rewrite(disk.body);

      const { merged, conflict } = mergeNoteVersions(base, disk, mine);
      const { body, id: _id, tags: _tags, createdAt: _createdAt, systemGroupType: _group, ...fields } = merged;
      const toContent = async (md: string) =>
        JSON.stringify(await headless.toBlocks(await swapAssetsToDataUrls(md, (name) => vault.readAsset(name))));
      const mergedContent = body === mine.body ? null : await toContent(body);
      const diskSnapshot: NoteSnapshot = {
        title: disk.title,
        content: stripInlineDataImagesForHistory(await toContent(disk.body)),
        tags: disk.tags,
        savedAt: Date.now(),
      };
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== note.id) return n;
          // 합치는 사이에 더 입력한 내용이 있으면 그 입력을 남긴다
          const typedMore = mergedContent !== null && n.content !== note.content;
          const content = mergedContent === null || typedMore ? n.content : mergedContent;
          const title = n.title === note.title ? fields.title : n.title;
          return {
            ...n,
            ...fields,
            title,
            content,
            tags: extractHashtags(title, content),
            history: conflict || typedMore ? [diskSnapshot, ...n.history].slice(0, MAX_HISTORY) : n.history,
            updatedAt: Math.max(n.updatedAt, fields.updatedAt),
          };
        }),
      );
      return serializeNoteFile({ ...note, ...fields }, body);
    };

    const doSave = async () => {
      const vault = getVault()!;
      try {
        const headless = await getHeadless();
        const seen = new Set<string>();
        for (const n of notes) {
          seen.add(n.id);
          // 변경되지 않은 노트(동일 객체 참조)는 Markdown 변환·이미지 분리·IPC를 모두 생략
          if (lastProcessedNoteRef.current.get(n.id) === n) continue;
          const body = await swapDataUrlsToAssets(
            headless.toMarkdown(n.content),
            n.id,
            (name, b64) => vault.writeAsset(name, b64),
          );
          const text = serializeNoteFile(n, body);
          if (lastSavedRef.current.get(n.id) !== text) {
            const mergedText = await mergeUnseenExternalEdit(vault, headless, n, text);
            const savedText = mergedText ?? text;
            const written = await vault.write(n.id, savedText);
            lastSavedRef.current.set(n.id, savedText);
            if (typeof written === 'number') {
              lastWrittenRef.current.set(n.id, written);
            } else {
              // 구버전 메인 프로세스 호환 (mtime 미반환)
              const { files } = await vault.list();
              const f = files.find((x) => x.id === n.id);
              if (f) lastWrittenRef.current.set(n.id, f.mtimeMs);
            }
          }
          lastProcessedNoteRef.current.set(n.id, n);
          // 변경 노트가 많을 때 UI 이벤트가 처리될 수 있도록 매 노트마다 이벤트 루프 양보
          await yieldToMain();
        }
        for (const id of [...lastSavedRef.current.keys()]) {
          if (!seen.has(id)) {
            await vault.delete(id);
            lastSavedRef.current.delete(id);
            lastWrittenRef.current.delete(id);
            lastProcessedNoteRef.current.delete(id);
          }
        }
        const prevSidecar = lastSidecarRef.current;
        const sidecarChanged =
          !prevSidecar ||
          prevSidecar.projects !== projects ||
          prevSidecar.histories.size !== notes.length ||
          notes.some((n) => prevSidecar.histories.get(n.id) !== n.history);
        if (sidecarChanged) {
          const prev = (await vault.readSidecar()) as Record<string, unknown>;
          await vault.writeSidecar({
            ...prev,
            projects,
            histories: Object.fromEntries(notes.map((n) => [n.id, n.history])),
          });
          lastSidecarRef.current = {
            projects,
            histories: new Map(notes.map((n) => [n.id, n.history as unknown])),
          };
        }
        setVaultError('');
      } catch (e) {
        setVaultError(`저장 실패: ${e instanceof Error ? e.message : e}`);
      } finally {
        isSavePendingRef.current = false;
      }
    };

    flushSaveRef.current = doSave;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      // 이전 저장이 진행 중이면 끝난 뒤 실행 (동시 실행으로 인한 중복 IPC·경합 방지)
      saveChainRef.current = saveChainRef.current.then(doSave, doSave);
    }, 1200);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [notes, projects, vaultMode, ready]);

  // 창 닫기/새로고침 시 미저장 데이터 강제 플러시
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (isSavePendingRef.current && flushSaveRef.current) {
        void flushSaveRef.current();
      }
      if (isLocalSavePendingRef.current && flushLocalSaveRef.current) {
        void flushLocalSaveRef.current();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // 파일 볼트 모드: 외부 변경 감지 (폴링 + 포커스)
  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // 신규(미확인) 노트/할일 추적 및 PWA/Electron 앱 아이콘 뱃지 동기화
  useEffect(() => {
    if (isPopoutWindow) return;
    const regularNoteIds: string[] = [];
    const todoTaskIds: string[] = [];
    for (const n of notes) {
      if (isSystemGroupNote(n)) continue;
      if (n.projectId === TODO_PROJECT_ID) {
        todoTaskIds.push(n.id);
      } else {
        regularNoteIds.push(n.id);
      }
    }
    setUnreadBadgeState((prev) => {
      const next = reconcileUnreadBadgeState(prev, regularNoteIds, todoTaskIds, {
        activeNoteId: selectedIdRef.current,
      });
      if (next !== prev) saveUnreadBadgeState(next);
      return next;
    });
  }, [notes, isPopoutWindow]);

  useEffect(() => {
    if (isPopoutWindow) return;
    syncAppBadge(totalUnreadCount);
  }, [totalUnreadCount, isPopoutWindow]);

  const syncReminderRef = useRef<((note: Note, prevCalendarEventId?: string | null) => void) | null>(null);
  const pollExternal = useCallback(async () => {
    const vault = getVault();
    if (!vault) return;
    if (isSavePendingRef.current) return;
    try {
      const headless = await getHeadless();
      const { files } = await vault.list();
      const byId = new Map(files.map((f) => [f.id, f]));
      const deleted = [...lastSavedRef.current.keys()].filter((id) => !byId.has(id));
      if (deleted.length > 0) {
        const doomed = new Set(deleted);
        setNotes((prev) => prev.filter((n) => !doomed.has(n.id)));
        if (selectedIdRef.current && doomed.has(selectedIdRef.current)) {
          setSelectedId(null);
        }
        for (const id of deleted) {
          lastSavedRef.current.delete(id);
          lastWrittenRef.current.delete(id);
        }
      }
      for (const f of files) {
        const known = lastSavedRef.current.has(f.id);
        if (!known) {
          const text = await vault.read(f.id);
          if (text == null) continue;
          const parsed = parseNoteFile(f.id, text);
          if (!parsed) continue;
          const withUrls = await swapAssetsToDataUrls(parsed.body, (name) => vault.readAsset(name));
          const blocks = await headless.toBlocks(withUrls);
          const content = JSON.stringify(blocks);
          const sidecar = (await vault.readSidecar()) as Record<string, unknown>;
          const histories = sidecarHistories(sidecar);
          const rawExtProjects = sidecarProjects(sidecar);
          const history = await normalizeHistory(histories[parsed.id], headless);
          const { projects: extProjects } = ensureTodoProjectAndGroups(rawExtProjects, []);
          setProjects(extProjects);
          setNotes((prev) => {
            if (prev.some((n) => n.id === f.id)) return prev;
            return [
              ...prev,
              {
                id: parsed.id,
                title: parsed.title,
                projectId: parsed.projectId,
                color: parsed.color || 'blue',
                reminder: parsed.reminder || null,
                content,
                tags: extractHashtags(parsed.title, content),
                pinned: parsed.pinned,
                favorite: parsed.favorite,
                parentId: parsed.parentId,
                attachments: parsed.attachments,
                comments: parsed.comments,
                todoMeta: parsed.todoMeta,
                systemGroupType: parsed.systemGroupType,
                syncedAt: GoogleDriveService.getNoteSyncedAt(parsed.id) ?? undefined,
                history,
                createdAt: parsed.createdAt,
                updatedAt: parsed.updatedAt,
              },
            ].sort(sortNotes);
          });
          lastSavedRef.current.set(f.id, text);
          lastWrittenRef.current.set(f.id, f.mtimeMs);
        } else if ((lastWrittenRef.current.get(f.id) ?? 0) < f.mtimeMs) {
          const text = await vault.read(f.id);
          if (text == null || text === lastSavedRef.current.get(f.id)) {
            lastWrittenRef.current.set(f.id, f.mtimeMs);
            continue;
          }
          const parsed = parseNoteFile(f.id, text);
          if (!parsed) continue;
          const withUrls = await swapAssetsToDataUrls(parsed.body, (name) => vault.readAsset(name));
          const blocks = await headless.toBlocks(withUrls);
          const content = JSON.stringify(blocks);
          // 파일을 읽는 사이 입력이 시작됐으면 저장할 때 합친다 (mergeUnseenExternalEdit)
          if (isSavePendingRef.current) return;
          // 본문이 그대로면(할일 완료·일정 변경 등) 메모리의 블록을 유지해 Markdown 변환으로 잃는 서식·블록 id 를 지킨다
          const savedText = lastSavedRef.current.get(f.id);
          const saved = savedText === undefined ? null : parseNoteFile(f.id, savedText);
          const bodyChanged = !saved || saved.body.trim() !== parsed.body.trim();
          const textChanged = bodyChanged || saved?.title !== parsed.title;
          const apply = () => {
            const before = notesRef.current.find((n) => n.id === f.id);
            setNotes((prev) =>
              prev.map((n) =>
                n.id === f.id
                  ? {
                      ...(textChanged ? withHistory(n, true) : n),
                      title: parsed.title,
                      projectId: parsed.projectId,
                      color: parsed.color || 'blue',
                      reminder: parsed.reminder || null,
                      content: bodyChanged ? content : n.content,
                      tags: extractHashtags(parsed.title, bodyChanged ? content : n.content),
                      pinned: parsed.pinned,
                      favorite: parsed.favorite,
                      parentId: parsed.parentId,
                      attachments: parsed.attachments ?? n.attachments,
                      comments: parsed.comments ?? n.comments,
                      todoMeta: parsed.todoMeta ?? n.todoMeta,
                      systemGroupType: parsed.systemGroupType ?? n.systemGroupType,
                      updatedAt: parsed.updatedAt,
                    }
                  : n,
              ),
            );
            // 이미 Google 캘린더에 올라간 알림이면 바뀐 시각·상태를 캘린더 일정에도 반영
            const eventId = before?.reminder?.calendarEventId;
            if (
              before &&
              eventId &&
              (parsed.reminder?.targetAt !== before.reminder?.targetAt ||
                parsed.title !== before.title ||
                parsed.todoMeta?.status !== before.todoMeta?.status)
            ) {
              syncReminderRef.current?.(
                { ...before, title: parsed.title, reminder: parsed.reminder || null, todoMeta: parsed.todoMeta ?? before.todoMeta },
                eventId,
              );
            }
          };
          if (selectedIdRef.current === f.id) {
            const currentInMem = notesRef.current.find((n) => n.id === f.id);
            if (currentInMem && parsed.updatedAt <= currentInMem.updatedAt) {
              // lastSavedRef 는 그대로 두어, 다음 저장 때 mergeUnseenExternalEdit 가 이 외부 버전을 합치게 한다
              lastWrittenRef.current.set(f.id, f.mtimeMs);
              continue;
            }
            // 동기 confirm()은 응답 전까지 렌더러 전체(저장·알람·동기화)를 정지시키므로 비차단 알림으로 대체
            externalApplyRef.current = () => {
              apply();
              lastSavedRef.current.set(f.id, text);
            };
            setExternalChange({ noteId: f.id, title: parsed.title });
          } else {
            apply();
            lastSavedRef.current.set(f.id, text);
          }
          lastWrittenRef.current.set(f.id, f.mtimeMs);
        }
      }
    } catch (e) {
      setVaultError(`동기화 확인 실패: ${e instanceof Error ? e.message : e}`);
    }
  }, []);

  useEffect(() => {
    if (!vaultMode || !ready) return;
    const t = setInterval(() => void pollExternal(), 8000);
    const onFocus = () => void pollExternal();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [vaultMode, ready, pollExternal]);

  const chooseVault = useCallback(async () => {
    const vault = getVault();
    if (!vault) return;
    const p = await vault.pickDir();
    if (!p) return;
    setVaultPath(p);
    lastSavedRef.current.clear();
    lastWrittenRef.current.clear();
    lastProcessedNoteRef.current.clear();
    lastSidecarRef.current = null;
    externalApplyRef.current = null;
    setExternalChange(null);
    setReady(false);
    setVaultGen((g) => g + 1);
  }, []);

  const acceptExternalChange = useCallback(() => {
    const fn = externalApplyRef.current;
    externalApplyRef.current = null;
    setExternalChange(null);
    if (fn) fn();
  }, []);

  const dismissExternalChange = useCallback(() => {
    externalApplyRef.current = null;
    setExternalChange(null);
  }, []);

  const resync = useCallback(async () => {
    await pollExternal();
  }, [pollExternal]);

  // --- 자동 노트/프로젝트 동기화는 Supabase 클라우드로 일원화 (Google Drive는 수동 백업/가져오기 전용) ---
  const queueNoteSync = useCallback((_note: Note) => {}, []);

  const queueProjectSync = useCallback((_project?: Project) => {}, []);

  const mutate = useCallback(
    (id: string, fn: (n: Note) => Note) => {
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id === id) {
            const updated = { ...fn(n), updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        }),
      );
    },
    [queueNoteSync, broadcastNoteUpsert],
  );

  const refreshTags = useCallback((note: Note, title: string, content: string): Note => {
    const tags = extractHashtags(title, content);
    return { ...note, title, content, tags };
  }, []);

  const select = useCallback((id: string | null) => {
    // 할일관리 시스템 그룹(To Do, Doing, Done, Drop)은 컨테이너이므로 에디터 노트로 선택하지 않음
    if (id && isSystemGroupNote(id)) {
      return;
    }
    // 노트 전환 시 미저장된 로컬 변경 즉시 flush
    if (isLocalSavePendingRef.current && flushLocalSaveRef.current) {
      if (localSaveTimerRef.current) clearTimeout(localSaveTimerRef.current);
      void flushLocalSaveRef.current();
    }
    // 타 프로젝트 노트 선택 시 프로젝트 자동 전환
    if (id) {
      const targetNote = notesRef.current.find((n) => n.id === id);
      if (targetNote && (targetNote.projectId || DEFAULT_PROJECT_ID) !== selectedProjectIdRef.current) {
        setSelectedProjectId(targetNote.projectId || DEFAULT_PROJECT_ID);
      }
    }
    setSelectedId(id);
    if (id) {
      selectedIdRef.current = id;
      markNoteAsRead(id);
      markNoteAsSeen(id);
    }
    if (id && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bullsnote:mobile-open-editor'));
    }
  }, [markNoteAsRead, markNoteAsSeen]);

  const openNote = useCallback(
    (id: string) => {
      setWorkspaceView('notes');
      setShowFavoriteOnly(false);
      select(id);
    },
    [select]
  );

  const openNoteInNewWindow = useCallback((noteId: string) => {
    if (!noteId || isSystemGroupNote(noteId)) return;
    if (window.bullsNote?.openNoteWindow) {
      void window.bullsNote.openNoteWindow(noteId);
      return;
    }
    const url = `${window.location.pathname}?popout=1&noteId=${encodeURIComponent(noteId)}`;
    window.open(url, `bullsnote-${noteId}`, 'width=960,height=740,noopener');
  }, []);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null,
    [projects, selectedProjectId],
  );

  const selectProject = useCallback(
    (id: string) => {
      setWorkspaceView('notes');
      setSelectedProjectId(id);
      setActiveTag(null);
      setSelectedDate(null);
      const pNotes = notes.filter(
        (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === id,
      );
      setSelectedId(pNotes[0]?.id ?? null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('bullsnote:mobile-open-list'));
      }
    },
    [notes],
  );

  const createProject = useCallback(
    (name: string, icon = '', parentId: string | null = null): string => {
      const check = canSetProjectParent(projectsRef.current, null, parentId);
      const validParentId = check.allowed ? parentId : null;
      const id = createProjectId();
      const newProj: Project = {
        id,
        name: name.trim() || '새 프로젝트',
        icon: icon.trim(),
        parentId: validParentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setProjects((prev) => [...prev, newProj]);
      setSelectedProjectId(id);
      setSelectedId(null);
      queueProjectSync(newProj);
      return id;
    },
    [queueProjectSync],
  );

  const updateProject = useCallback(
    (id: string, patch: Partial<Pick<Project, 'name' | 'icon' | 'parentId'>>) => {
      setProjects((prev) => {
        if (patch.parentId !== undefined) {
          const check = canSetProjectParent(prev, id, patch.parentId ?? null);
          if (!check.allowed) {
            alert(check.reason || '상위 폴더를 변경할 수 없습니다.');
            return prev;
          }
        }
        return prev.map((p) => {
          if (p.id === id) {
            const updated: Project = {
              ...p,
              name: patch.name !== undefined ? patch.name.trim() || p.name : p.name,
              icon: patch.icon !== undefined ? patch.icon.trim() : p.icon,
              parentId: patch.parentId !== undefined ? patch.parentId ?? null : p.parentId ?? null,
              updatedAt: Date.now(),
            };
            queueProjectSync(updated);
            return updated;
          }
          return p;
        });
      });
    },
    [queueProjectSync],
  );

  const setProjectParent = useCallback(
    (id: string, parentId: string | null): { success: boolean; error?: string } => {
      const check = canSetProjectParent(projectsRef.current, id, parentId);
      if (!check.allowed) {
        return { success: false, error: check.reason };
      }
      setProjects((prev) =>
        prev.map((p) => {
          if (p.id === id) {
            if ((p.parentId ?? null) === (parentId ?? null)) return p;
            const updated: Project = {
              ...p,
              parentId: parentId ?? null,
              updatedAt: Date.now(),
            };
            queueProjectSync(updated);
            return updated;
          }
          return p;
        }),
      );
      return { success: true };
    },
    [queueProjectSync],
  );

  const indentProject = useCallback(
    (id: string) => {
      setProjects((prev) => {
        const regular = prev.filter((p) => p.id !== TODO_PROJECT_ID);
        const sortFn =
          projectSortOption.field === 'none'
            ? undefined
            : (a: Project, b: Project) => compareProjects(a, b, projectSortOption);
        const treeNodes = buildProjectTree(regular, sortFn);

        let prevSiblingId: string | null = null;
        const findSibling = (list: ProjectTreeNode[]): boolean => {
          for (let i = 0; i < list.length; i++) {
            if (list[i].project.id === id) {
              if (i > 0) prevSiblingId = list[i - 1].project.id;
              return true;
            }
            if (findSibling(list[i].children)) return true;
          }
          return false;
        };
        findSibling(treeNodes);
        if (!prevSiblingId) return prev;

        const check = canSetProjectParent(prev, id, prevSiblingId);
        if (!check.allowed) {
          alert(check.reason || '더 이상 하위 단계로 들여쓰기할 수 없습니다.');
          return prev;
        }

        return prev.map((p) => {
          if (p.id === id) {
            const updated: Project = { ...p, parentId: prevSiblingId, updatedAt: Date.now() };
            queueProjectSync(updated);
            return updated;
          }
          return p;
        });
      });
    },
    [projectSortOption, queueProjectSync],
  );

  const outdentProject = useCallback(
    (id: string) => {
      setProjects((prev) => {
        const target = prev.find((p) => p.id === id);
        if (!target || !target.parentId) return prev;
        const parent = prev.find((p) => p.id === target.parentId);
        const nextParentId = parent?.parentId ?? null;
        return prev.map((p) => {
          if (p.id === id) {
            const updated: Project = { ...p, parentId: nextParentId, updatedAt: Date.now() };
            queueProjectSync(updated);
            return updated;
          }
          return p;
        });
      });
    },
    [queueProjectSync],
  );

  const deleteProject = useCallback(
    (id: string) => {
      if (id === TODO_PROJECT_ID) {
        alert('할일관리 프로젝트는 기본 시스템 프로젝트이므로 삭제할 수 없습니다.');
        return;
      }
      setProjects((prev) => {
        const doomedProjectIds = getProjectDescendantIds(prev, id);
        const remainingRegular = prev.filter(
          (p) => p.id !== TODO_PROJECT_ID && !doomedProjectIds.has(p.id),
        );
        if (remainingRegular.length < 1) {
          alert('최소 1개의 일반 폴더(프로젝트)는 유지되어야 합니다.');
          return prev;
        }
        const remaining = prev.filter((p) => !doomedProjectIds.has(p.id));
        const doomedNotes = notesRef.current.filter((n) =>
          doomedProjectIds.has(n.projectId || DEFAULT_PROJECT_ID),
        );
        setNotes((prevNotes) =>
          prevNotes.filter((n) => !doomedProjectIds.has(n.projectId || DEFAULT_PROJECT_ID)),
        );
        if (doomedProjectIds.has(selectedProjectId)) {
          const nextProj = remainingRegular[0] ?? remaining[0];
          setSelectedProjectId(nextProj.id);
          const nextNotes = notesRef.current.filter(
            (n) => (n.projectId || DEFAULT_PROJECT_ID) === nextProj.id,
          );
          setSelectedId(nextNotes[0]?.id ?? null);
        }
        if (GoogleDriveService.isConnected() && googleConfig.autoSync) {
          for (const pid of doomedProjectIds) {
            GoogleDriveService.recordDeletedProject(pid);
          }
          for (const dn of doomedNotes) {
            GoogleDriveService.recordDeletedNote(dn.id);
          }
          queueProjectSync();
        }
        if (supabaseUserRef.current) {
          const uid = supabaseUserRef.current.id;
          // 실패해도 대기열에 남아 다음 동기화에서 재시도된다 (오프라인 삭제 후 부활 방지)
          void SupabaseService.deleteWithRetryQueue(uid, 'projects', Array.from(doomedProjectIds)).catch(() => {});
          if (doomedNotes.length > 0) {
            void SupabaseService.deleteWithRetryQueue(
              uid,
              'notes',
              doomedNotes.map((dn) => dn.id),
            ).catch(() => {});
          }
        }
        return remaining;
      });
    },
    [selectedProjectId, googleConfig.autoSync, queueProjectSync],
  );

  const moveNoteToProject = useCallback(
    (noteId: string, targetProjectId: string) => {
      setNotes((prev) => {
        const targetIds = getDescendantIds(prev, noteId);
        return prev.map((n) => {
          if (targetIds.has(n.id)) {
            const isRoot = n.id === noteId;
            const updated = {
              ...n,
              projectId: targetProjectId,
              parentId: isRoot ? null : n.parentId,
              updatedAt: Date.now(),
            };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        });
      });
    },
    [queueNoteSync, broadcastNoteUpsert],
  );

  const create = useCallback(
    (parentId: string | null = null) => {
      const isTodoProj = selectedProjectId === TODO_PROJECT_ID;
      const effectiveParentId = isTodoProj && !parentId ? TODO_GROUP_TODO_ID : parentId;
      let initialColor = 'blue';
      if (effectiveParentId) {
        const parent = notes.find((x) => x.id === effectiveParentId);
        if (parent?.color) {
          initialColor = parent.color;
        }
      }
      const todoStatus =
        isTodoProj && effectiveParentId ? GROUP_ID_TO_STATUS[effectiveParentId] || 'todo' : undefined;
      const n = createEmptyNote({
        title: isTodoProj ? '새 할일' : '새 노트',
        projectId: selectedProjectId,
        parentId: effectiveParentId,
        color: initialColor,
        todoMeta: todoStatus ? { status: todoStatus } : undefined,
      });
      setNotes((prev) => [n, ...prev]);
      selectedIdRef.current = n.id;
      setSelectedId(n.id);
      markNoteAsRead(n.id);
      queueNoteSync(n);
      broadcastNoteUpsert(n);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('bullsnote:mobile-open-editor'));
      }
    },
    [selectedProjectId, notes, queueNoteSync, broadcastNoteUpsert, markNoteAsRead],
  );

  const duplicate = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const src = prev.find((n) => n.id === id);
        if (!src) return prev;
        const copy: Note = {
          ...src,
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
          projectId: src.projectId || selectedProjectId,
          title: `${src.title} (복사본)`,
          history: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        queueNoteSync(copy);
        broadcastNoteUpsert(copy);
        return [copy, ...prev];
      });
    },
    [selectedProjectId, queueNoteSync, broadcastNoteUpsert],
  );


  /** 노트/할일 알람을 Google Calendar 일정으로 백그라운드 동기화 (모바일 푸시 알림 연동) */
  const syncNoteReminderWithCalendar = useCallback(
    (note: Note, prevCalendarEventId?: string | null) => {
      if (!GoogleDriveService.isConnected()) return;

      const isTodoDrop = note.projectId === TODO_PROJECT_ID && note.todoMeta?.status === 'drop';
      const reminder = note.reminder;
      const shouldDelete = !reminder || reminder.syncToCalendar === false || isTodoDrop;

      if (shouldDelete) {
        const eventIdToDelete = prevCalendarEventId || reminder?.calendarEventId;
        if (eventIdToDelete) {
          void GoogleCalendarService.deleteReminderEvent(eventIdToDelete);
        }
        if (reminder && (reminder.calendarEventId || reminder.calendarHtmlLink || reminder.calendarSyncError)) {
          setNotes((prev) =>
            prev.map((n) => {
              if (n.id !== note.id || !n.reminder) return n;
              const cleaned: Note = {
                ...n,
                reminder: {
                  ...n.reminder,
                  calendarEventId: null,
                  calendarHtmlLink: null,
                  calendarSyncError: null,
                },
              };
              queueNoteSync(cleaned);
              return cleaned;
            }),
          );
        }
        return;
      }

      void GoogleCalendarService.upsertReminderEvent(note, reminder).then((res) => {
        setNotes((prev) =>
          prev.map((n) => {
            if (n.id !== note.id || !n.reminder) return n;
            const nextEventId = res.eventId ?? n.reminder.calendarEventId ?? null;
            const nextHtmlLink = res.htmlLink ?? n.reminder.calendarHtmlLink ?? null;
            const nextError = res.error ?? null;
            if (
              n.reminder.calendarEventId === nextEventId &&
              n.reminder.calendarHtmlLink === nextHtmlLink &&
              (n.reminder.calendarSyncError ?? null) === nextError
            ) {
              return n;
            }
            const updated: Note = {
              ...n,
              reminder: {
                ...n.reminder,
                calendarEventId: nextEventId,
                calendarHtmlLink: nextHtmlLink,
                calendarSyncError: nextError,
              },
            };
            queueNoteSync(updated);
            return updated;
          }),
        );
      });
    },
    [queueNoteSync],
  );
  syncReminderRef.current = syncNoteReminderWithCalendar;

  const remove = useCallback(
    (id: string) => {
      const target = notesRef.current.find((n) => n.id === id);
      if (isSystemGroupNote(target)) {
        alert(`'${target?.title || '시스템'}' 그룹은 할일 관리의 필수 상위 그룹이므로 삭제할 수 없습니다.`);
        return;
      }
      setNotes((prev) => {
        const currentTarget = prev.find((n) => n.id === id);
        if (!currentTarget || isSystemGroupNote(currentTarget)) return prev;

        const doomed = getDescendantIds(prev, id);
        // 삭제되는 노트에 연동된 Google Calendar 일정이 있으면 함께 삭제
        if (GoogleDriveService.isConnected()) {
          for (const n of prev) {
            if (doomed.has(n.id) && n.reminder?.calendarEventId) {
              void GoogleCalendarService.deleteReminderEvent(n.reminder.calendarEventId);
            }
          }
        }
        // 삭제되는 할일에 연결된 Google Tasks 할일도 함께 삭제 (실패 시 대기열에 남겨 다음 동기화 때 재시도)
        if (GoogleTasksService.isEnabled()) {
          let queued = false;
          for (const n of prev) {
            const link = n.todoMeta?.gtask;
            if (doomed.has(n.id) && link?.taskId) {
              GoogleTasksService.queueDelete(link.listId, link.taskId);
              queued = true;
            }
          }
          if (queued) void GoogleTasksService.flushPendingDeletes();
        }
        const next = prev.filter((n) => !doomed.has(n.id));
        // 끊어진 자식 참조 방지: 삭제된 노트를 부모로 가진 노트는 루트(또는 할일 기본 그룹)로 복구
        const fixed = next.map((n) =>
          n.parentId && doomed.has(n.parentId)
            ? { ...n, parentId: n.projectId === TODO_PROJECT_ID ? TODO_GROUP_TODO_ID : null }
            : n,
        );
        if (selectedId && doomed.has(selectedId)) {
          const siblings = fixed.filter(
            (n) =>
              !isSystemGroupNote(n) &&
              (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectId &&
              n.parentId === currentTarget.parentId,
          );
          const projectRemaining = fixed.filter(
            (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectId,
          );
          setSelectedId(siblings[0]?.id ?? projectRemaining[0]?.id ?? null);
        }
        // 연결/자동동기화 상태와 무관하게 삭제 이력을 항상 기록하여 다음 동기화 시 부활 방지
        for (const doomedId of doomed) {
          GoogleDriveService.recordDeletedNote(doomedId);
        }
        if (supabaseUserRef.current) {
          // 실패해도 대기열에 남아 다음 동기화에서 재시도된다 (오프라인 삭제 후 부활 방지)
          void SupabaseService.deleteWithRetryQueue(supabaseUserRef.current.id, 'notes', Array.from(doomed)).catch(
            () => {},
          );
        }
        NoteRepository.save(fixed);
        broadcastNoteDelete(id);
        if (GoogleDriveService.isConnected() && googleConfig.autoSync) {
          queueProjectSync();
        }
        return fixed;
      });
    },
    [selectedId, selectedProjectId, googleConfig.autoSync, queueProjectSync, broadcastNoteDelete],
  );

  const updateTitle = useCallback(
    (id: string, title: string) => {
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id === id) {
            // 내용 변경이 없으면 updatedAt 갱신 및 동기화 스킵
            if (n.title === title) return n;
            const updated = { ...refreshTags(withHistory(n), title, n.content), updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        }),
      );
    },
    [refreshTags, queueNoteSync, broadcastNoteUpsert],
  );

  const updateContent = useCallback(
    (id: string, content: string) => {
      setNotes((prev) => {
        let updatedTarget: Note | undefined;
        const nextList = prev.map((n) => {
          if (n.id === id) {
            // 내용 변경이 없으면 updatedAt 갱신, 히스토리 스냅샷 및 동기화 스킵
            if (n.content === content) return n;
            const updated = { ...refreshTags(withHistory(n), n.title, content), updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            updatedTarget = updated;
            return updated;
          }
          return n;
        });

        // 일반 노트의 체크리스트 항목이 체크/해제되었을 때, 연결된 할일 노트의 상태를 자동 동기화
        if (updatedTarget && updatedTarget.projectId !== TODO_PROJECT_ID) {
          const syncRes = syncSourceChecklistToTodoNotes(updatedTarget, content, nextList);
          if (syncRes.changed) {
            const prevMap = new Map(nextList.map((item) => [item.id, item]));
            syncRes.updatedNotes.forEach((n) => {
              if (n.projectId === TODO_PROJECT_ID && n.todoMeta?.sourceNoteId === id) {
                queueNoteSync(n);
                broadcastNoteUpsert(n);
                const prevTodo = prevMap.get(n.id);
                if (prevTodo && prevTodo.todoMeta?.status !== n.todoMeta?.status && n.reminder) {
                  syncNoteReminderWithCalendar(n, n.reminder.calendarEventId);
                }
              }
            });
            return syncRes.updatedNotes;
          }
        }

        return nextList;
      });
    },
    [refreshTags, queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  const updateColor = useCallback(
    (id: string, color: string) => {
      setNotes((prev) => {
        // 부모 노드의 색상 변경 시 모든 자손(자식, 손자 등) 노드의 색상도 함께 연동 변경
        const targetIds = getDescendantIds(prev, id);
        return prev.map((n) => {
          if (targetIds.has(n.id)) {
            if (n.color === color) return n;
            const updated = { ...n, color, updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        });
      });
    },
    [queueNoteSync, broadcastNoteUpsert],
  );

  const setReminder = useCallback(
    (id: string, reminder: NoteReminder | null) => {
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id === id) {
            const prevEventId = n.reminder?.calendarEventId ?? null;
            const prevHtmlLink = n.reminder?.calendarHtmlLink ?? null;
            const mergedReminder: NoteReminder | null = reminder
              ? {
                  ...reminder,
                  syncToCalendar: reminder.syncToCalendar ?? true,
                  calendarEventId:
                    reminder.syncToCalendar === false
                      ? null
                      : (reminder.calendarEventId ?? prevEventId),
                  calendarHtmlLink:
                    reminder.syncToCalendar === false
                      ? null
                      : (reminder.calendarHtmlLink ?? prevHtmlLink),
                  calendarSyncError: null,
                }
              : null;
            const updated: Note = { ...n, reminder: mergedReminder, updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            syncNoteReminderWithCalendar(updated, prevEventId);
            return updated;
          }
          return n;
        }),
      );
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  const dismissReminder = useCallback(
    (id: string) => {
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== id || !n.reminder) return n;
          let updated: Note;
          if (n.reminder.repeat !== 'none') {
            const nextTime = computeNextReminderTime(n.reminder.targetAt, n.reminder.repeat);
            updated = {
              ...n,
              reminder: {
                ...n.reminder,
                targetAt: nextTime,
                repeat: n.reminder.repeat,
                dismissed: false,
                snoozedUntil: null,
              },
              updatedAt: Date.now(),
            };
          } else {
            updated = {
              ...n,
              reminder: {
                ...n.reminder,
                dismissed: true,
                snoozedUntil: null,
              },
              updatedAt: Date.now(),
            };
          }
          queueNoteSync(updated);
          broadcastNoteUpsert(updated);
          syncNoteReminderWithCalendar(updated, n.reminder.calendarEventId);
          return updated;
        }),
      );
      setActiveAlarmNote((cur) => (cur?.id === id ? null : cur));
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  const snoozeReminder = useCallback(
    (id: string, minutes = 5) => {
      const snoozeMs = Date.now() + minutes * 60 * 1000;
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== id || !n.reminder) return n;
          const updated = {
            ...n,
            reminder: {
              ...n.reminder,
              snoozedUntil: snoozeMs,
            },
            updatedAt: Date.now(),
          };
          queueNoteSync(updated);
          broadcastNoteUpsert(updated);
          syncNoteReminderWithCalendar(updated, n.reminder.calendarEventId);
          return updated;
        }),
      );
      setActiveAlarmNote((cur) => (cur?.id === id ? null : cur));
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  const closeAlarmModal = useCallback(() => {
    setActiveAlarmNote(null);
  }, []);

  const togglePin = useCallback(
    (id: string) =>
      mutate(id, (n) => {
        if (isSystemGroupNote(n)) return n;
        return { ...n, pinned: !n.pinned };
      }),
    [mutate],
  );
  const toggleFavorite = useCallback(
    (id: string) =>
      mutate(id, (n) => {
        if (isSystemGroupNote(n)) return n;
        return { ...n, favorite: !n.favorite };
      }),
    [mutate],
  );

  const addComment = useCallback(
    (noteId: string, content: string, author?: string, parentId?: string | null) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const now = Date.now();
      const authorName = (author || googleConfig.user?.name || '나').trim() || '나';
      mutate(noteId, (n) => {
        if (isSystemGroupNote(n)) return n;
        const existing = n.comments || [];
        // 하위 댓글은 최상위 부모 댓글에 연결해 1단계 스레드 구조를 유지
        let resolvedParentId: string | null = null;
        if (parentId) {
          const targetParent = existing.find((c) => c.id === parentId);
          if (targetParent) {
            resolvedParentId = targetParent.parentId || targetParent.id;
          }
        }
        const nextComments = [
          ...existing,
          {
            id: createCommentId(),
            content: trimmed,
            author: authorName,
            ...(resolvedParentId ? { parentId: resolvedParentId } : {}),
            resolved: false,
            createdAt: now,
            updatedAt: now,
          },
        ];
        return { ...n, comments: nextComments };
      });
    },
    [mutate, googleConfig.user?.name],
  );

  const updateComment = useCallback(
    (noteId: string, commentId: string, content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const now = Date.now();
      mutate(noteId, (n) => {
        if (isSystemGroupNote(n)) return n;
        const comments = n.comments || [];
        if (!comments.some((c) => c.id === commentId)) return n;
        return {
          ...n,
          comments: comments.map((c) =>
            c.id === commentId ? { ...c, content: trimmed, updatedAt: now } : c,
          ),
        };
      });
    },
    [mutate],
  );

  const deleteComment = useCallback(
    (noteId: string, commentId: string) => {
      mutate(noteId, (n) => {
        if (isSystemGroupNote(n)) return n;
        const comments = n.comments || [];
        if (!comments.some((c) => c.id === commentId)) return n;
        return {
          ...n,
          comments: removeCommentWithReplies(comments, commentId),
        };
      });
    },
    [mutate],
  );

  const toggleCommentResolved = useCallback(
    (noteId: string, commentId: string) => {
      mutate(noteId, (n) => {
        if (isSystemGroupNote(n)) return n;
        const comments = n.comments || [];
        if (!comments.some((c) => c.id === commentId)) return n;
        return {
          ...n,
          comments: comments.map((c) =>
            c.id === commentId ? { ...c, resolved: !c.resolved } : c,
          ),
        };
      });
    },
    [mutate],
  );

  const setParent = useCallback(
    (id: string, parentId: string | null) => {
      setNotes((prev) => {
        if (parentId === id) return prev;
        // 사이클 방지: 자손을 부모로 지정 불가
        if (parentId && getDescendantIds(prev, id).has(parentId)) return prev;
        if (parentId && !prev.some((n) => n.id === parentId)) return prev;

        const targetNote = prev.find((n) => n.id === id);
        // 시스템 그룹 노트 자체는 부모를 변경할 수 없음
        if (isSystemGroupNote(targetNote)) return prev;

        // 할일 노트를 다른 할일 그룹(To Do, Doing, Done, Drop) 또는 다른 할일 카드의 하위로 이동하는 경우
        if (targetNote && targetNote.projectId === TODO_PROJECT_ID && parentId) {
          if (GROUP_ID_TO_STATUS[parentId]) {
            const newStatus = GROUP_ID_TO_STATUS[parentId];
            if (targetNote.parentId === parentId && targetNote.todoMeta?.status === newStatus) return prev;
            const syncRes = syncTodoStatusToSourceNote(targetNote, newStatus, prev, {
              moveToGroupRoot: true,
            });
            const changedSet = new Set(syncRes.changedNoteIds);
            syncRes.updatedNotes.forEach((n) => {
              if (changedSet.has(n.id)) {
                queueNoteSync(n);
                if (n.projectId === TODO_PROJECT_ID && n.reminder) {
                  syncNoteReminderWithCalendar(n, n.reminder.calendarEventId);
                }
              }
            });
            return syncRes.updatedNotes;
          }

          const parentNote = prev.find((n) => n.id === parentId);
          if (parentNote && parentNote.projectId === TODO_PROJECT_ID) {
            const newStatus = getEffectiveTodoStatus(parentNote, prev);
            const movedTarget: Note = {
              ...targetNote,
              parentId,
              updatedAt: Date.now(),
            };
            const listWithMovedParent = prev.map((n) => (n.id === id ? movedTarget : n));
            const syncRes = syncTodoStatusToSourceNote(movedTarget, newStatus, listWithMovedParent, {
              moveToGroupRoot: false,
            });
            const changedSet = new Set(syncRes.changedNoteIds);
            syncRes.updatedNotes.forEach((n) => {
              if (changedSet.has(n.id)) {
                queueNoteSync(n);
                if (n.projectId === TODO_PROJECT_ID && n.reminder) {
                  syncNoteReminderWithCalendar(n, n.reminder.calendarEventId);
                }
              }
            });
            return syncRes.updatedNotes;
          }
        }

        const parentColor = parentId ? prev.find((n) => n.id === parentId)?.color : null;
        const targetIds = parentColor ? getDescendantIds(prev, id) : null;

        return prev.map((n) => {
          if (n.id === id) {
            const updated = {
              ...n,
              parentId,
              color: parentColor || n.color,
              updatedAt: Date.now(),
            };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          if (targetIds && targetIds.has(n.id) && parentColor) {
            const updated = { ...n, color: parentColor, updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        });
      });
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  /** 이전 형제를 부모로 (들여쓰기) */
  const indent = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const target = prev.find((n) => n.id === id);
        if (!target) return prev;
        if (isSystemGroupNote(target)) return prev;
        const siblings = prev
          .filter(
            (n) =>
              (n.projectId || DEFAULT_PROJECT_ID) === (target.projectId || DEFAULT_PROJECT_ID) &&
              (n.parentId ?? null) === (target.parentId ?? null),
          )
          .sort(sortNotes);
        const idx = siblings.findIndex((n) => n.id === id);
        if (idx <= 0) return prev;
        const newParent = siblings[idx - 1];
        if (getDescendantIds(prev, id).has(newParent.id)) return prev;
        return prev.map((n) => {
          if (n.id === id) {
            const updated = { ...n, parentId: newParent.id, updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        });
      });
    },
    [queueNoteSync, broadcastNoteUpsert],
  );

  /** 부모의 형제로 (내어쓰기) */
  const outdent = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const target = prev.find((n) => n.id === id);
        if (!target || !target.parentId) return prev;
        if (isSystemGroupNote(target)) return prev;
        // 할일 관리의 최상위 상태 그룹(To Do, Doing, Done, Drop) 직속 카드는 그룹 밖(루트)으로 내어쓰기 불가
        if (isSystemGroupNote(target.parentId)) return prev;
        const parent = prev.find((n) => n.id === target.parentId);
        if (!parent || isSystemGroupNote(parent)) return prev;
        const grandParent = parent?.parentId ?? null;
        return prev.map((n) => {
          if (n.id === id) {
            const updated = { ...n, parentId: grandParent, updatedAt: Date.now() };
            queueNoteSync(updated);
            broadcastNoteUpsert(updated);
            return updated;
          }
          return n;
        });
      });
    },
    [queueNoteSync, broadcastNoteUpsert],
  );

  /** 히스토리 스냅샷으로 복원 (현재 상태는 강제 저장) */
  const restoreHistory = useCallback(
    (id: string, savedAt: number) => {
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== id) return n;
          const snap = n.history.find((h) => h.savedAt === savedAt);
          if (!snap) return n;
          const cur: Note = withHistory(n, true);
          const restoredTags = snap.tags.length > 0 ? snap.tags : extractHashtags(snap.title, snap.content);
          const updated = {
            ...refreshTags(cur, snap.title, snap.content),
            tags: restoredTags,
            updatedAt: Date.now(),
          };
          queueNoteSync(updated);
          broadcastNoteUpsert(updated);
          return updated;
        }),
      );
    },
    [refreshTags, queueNoteSync, broadcastNoteUpsert],
  );

  const exportAll = useCallback(() => {
    const blob = new Blob([NoteRepository.exportJson(notes, projects)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bullsnote-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [notes, projects]);

  const importFromFile = useCallback(async (file: File) => {
    const text = await file.text();
    const imported = NoteRepository.importJson(text);
    if (imported.projects && imported.projects.length > 0) {
      setProjects((prev) => {
        const ids = new Set(prev.map((p) => p.id));
        const fresh = imported.projects!.filter((p) => !ids.has(p.id));
        return [...prev, ...fresh];
      });
    }
    setNotes((prev) => {
      const ids = new Set(prev.map((n) => n.id));
      const fresh = imported.notes.filter((n) => !ids.has(n.id));
      return [...fresh, ...prev].sort(sortNotes);
    });
  }, []);

  // 현재 선택된 프로젝트의 노트들
  const currentProjectNotes = useMemo(
    () => notes.filter((n) => (n.projectId || DEFAULT_PROJECT_ID) === selectedProjectId),
    [notes, selectedProjectId],
  );

  // 선택된 노트가 현재 프로젝트에 없으면 첫 번째 일반 노트로 동기화 (시스템 그룹 노트 제외)
  useEffect(() => {
    if (!ready || isPopoutWindow) return;
    if (selectedId && isSystemGroupNote(selectedId)) {
      const selectable = currentProjectNotes.filter((n) => !isSystemGroupNote(n));
      setSelectedId(selectable[0]?.id ?? null);
      return;
    }
    if (selectedId && !currentProjectNotes.some((n) => n.id === selectedId)) {
      const stillExistsInAll = notes.some((n) => n.id === selectedId);
      if (
        stillExistsInAll &&
        (showFavoriteOnly || selectedDate !== null || search.trim() !== '' || quickFilter !== 'all')
      ) {
        return;
      }
      const selectable = currentProjectNotes.filter((n) => !isSystemGroupNote(n));
      setSelectedId(selectable[0]?.id ?? null);
    }
  }, [
    selectedProjectId,
    ready,
    selectedId,
    currentProjectNotes,
    notes,
    showFavoriteOnly,
    selectedDate,
    search,
    quickFilter,
    isPopoutWindow,
  ]);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of currentProjectNotes) for (const t of n.tags) map.set(t, (map.get(t) ?? 0) + 1);
    return [...map.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
  }, [currentProjectNotes]);

  const isFiltering =
    search.trim() !== '' ||
    activeTag !== null ||
    selectedDate !== null ||
    showFavoriteOnly ||
    quickFilter !== 'all' ||
    newOnlyFilter ||
    (searchScope === 'all' && search.trim() !== '');

  const flat = useMemo(() => {
    // 1. 검색 쿼리가 입력된 경우 고도화된 검색 엔진(초성, 다중단어 AND, 연산자, 관련도 랭킹) 사용
    if (search.trim() !== '') {
      const searchResults = searchNotes(notes, search, projects, {
        scope: searchScope,
        selectedProjectId,
      });

      return searchResults
        .map((r) => r.note)
        .filter((n) => !isSystemGroupNote(n))
        .filter((n) => (newOnlyFilter ? newNoteIds.has(n.id) : true))
        .filter((n) => (showFavoriteOnly ? n.favorite : true))
        .filter((n) => (activeTag ? n.tags.includes(activeTag) : true))
        .filter((n) => {
          if (!selectedDate) return true;
          return formatDateIso(new Date(n.createdAt || 0)) === selectedDate;
        })
        .filter((n) => {
          if (quickFilter === 'favorite') return n.favorite;
          if (quickFilter === 'pinned') return n.pinned;
          if (quickFilter === 'reminder') return Boolean(n.reminder && !n.reminder.dismissed);
          if (quickFilter === 'attachment') return Boolean(n.attachments && n.attachments.length > 0);
          return true;
        });
    }

    // 2. 검색 쿼리 없이 필터(즐겨찾기, 태그, 날짜, 퀵필터, 새 항목)만 활성화된 경우
    const isDateFiltered = selectedDate !== null;
    const isQuickFiltered = quickFilter !== 'all';
    const isFavFiltered = showFavoriteOnly;
    const pool =
      (searchScope === 'all' && (isQuickFiltered || isDateFiltered)) || isFavFiltered || newOnlyFilter
        ? notes
        : currentProjectNotes;

    return pool
      .filter((n) => !isSystemGroupNote(n))
      .filter((n) => (newOnlyFilter ? newNoteIds.has(n.id) : true))
      .filter((n) => (showFavoriteOnly ? n.favorite : true))
      .filter((n) => (activeTag ? n.tags.includes(activeTag) : true))
      .filter((n) => {
        if (!selectedDate) return true;
        return formatDateIso(new Date(n.createdAt || 0)) === selectedDate;
      })
      .filter((n) => {
        if (quickFilter === 'favorite') return n.favorite;
        if (quickFilter === 'pinned') return n.pinned;
        if (quickFilter === 'reminder') return Boolean(n.reminder && !n.reminder.dismissed);
        if (quickFilter === 'attachment') return Boolean(n.attachments && n.attachments.length > 0);
        return true;
      })
      .sort(newOnlyFilter ? (a, b) => b.createdAt - a.createdAt : noteComparator);
  }, [
    notes,
    currentProjectNotes,
    projects,
    search,
    searchScope,
    selectedProjectId,
    activeTag,
    selectedDate,
    showFavoriteOnly,
    quickFilter,
    newOnlyFilter,
    newNoteIds,
    noteComparator,
  ]);

  const tree = useMemo(
    () => buildTree(isFiltering ? flat : currentProjectNotes, noteComparator),
    [isFiltering, flat, currentProjectNotes, noteComparator],
  );

  // --- Google Drive 수동 백업 · 1회 가져오기 액션 (자동 노트 동기화는 Supabase로 통합) ---
  const syncWithGoogleDrive = useCallback(async (isSilent = false) => {
    if (!GoogleDriveService.isConnected()) return;

    // 오프라인 상태일 때 백그라운드(자동/폴링) 동기화는 즉시 건너뛰고, 수동 동기화만 안내 메시지 표시
    if (GoogleDriveService.isOffline()) {
      if (!isSilent) {
        setSyncError('현재 오프라인 상태입니다. 인터넷이 연결되면 다시 시도해주세요.');
      }
      return;
    }

    // 이미 동기화가 진행 중인 경우, 사용자가 수동으로 버튼을 눌렀다면 로딩 표시만 활성화하고 대기
    if (isSyncingRef.current) {
      if (!isSilent) {
        setIsSyncing(true);
      }
      return;
    }

    // 자동 백그라운드 동기화인 경우, 사용자가 타이핑 중이면 작업 방해 방지를 위해 건너뜀
    if (isSilent && isLocalSavePendingRef.current) {
      return;
    }

    if (!isSilent) {
      setIsSyncing(true);
      setSyncError(null);
    }
    isSyncingRef.current = true;

    // 극단적인 네트워크 지연 시에도 동기화 락(isSyncingRef)이 영구 고착되지 않도록 60초 워치독 적용
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const curNotes = notesRef.current;
      const curProjects = projectsRef.current;
      const syncPromise = GoogleDriveService.syncAll(curNotes, curProjects);
      const timeoutPromise = new Promise<Awaited<ReturnType<typeof GoogleDriveService.syncAll>>>((resolve) => {
        watchdogTimer = setTimeout(() => {
          resolve({
            success: false,
            error: '네트워크 속도가 매우 느려 동기화 제한 시간(60초)을 초과했습니다. 잠시 후 자동으로 재시도됩니다.',
            notes: curNotes,
            projects: curProjects,
            hasRemoteChanges: false,
          });
        }, 60_000);
      });
      const res = await Promise.race([syncPromise, timeoutPromise]);
      if (res.success) {
        setSyncError(null);
        setGoogleConfigState(GoogleDriveService.getConfig());
        if (!res.hasRemoteChanges) {
          return;
        }
        const latestLocalMap = new Map(notesRef.current.map((n) => [n.id, n]));
        const reconciledNotes = res.notes.map((syncedNote) => {
          const latestLocal = latestLocalMap.get(syncedNote.id);
          if (latestLocal && latestLocal.updatedAt > syncedNote.updatedAt) {
            return { ...latestLocal, syncedAt: syncedNote.syncedAt };
          }
          return syncedNote;
        });
        const ensured = ensureTodoProjectAndGroups(res.projects, reconciledNotes);
        const sortedNotes = ensured.notes.sort(sortNotes);
        const nextProjects = ensured.projects;
        notesRef.current = sortedNotes;
        projectsRef.current = nextProjects;
        setNotes(sortedNotes);
        setProjects(nextProjects);
        NoteRepository.save(sortedNotes);
        NoteRepository.saveProjects(nextProjects);
        setGoogleConfigState(GoogleDriveService.getConfig());

        // Supabase 로그인 상태라면 Drive에서 가져온 노트를 즉시 Supabase 클라우드로 동기화
        if (supabaseUserRef.current) {
          void syncSupabaseNowRef.current(true);
        }

        // 선택 상태 보정: 동기화 후 현재 선택된 프로젝트와 노트가 유효하지 않으면 서버 데이터 기준으로 안전하게 재선택
        const currentProjId = selectedProjectIdRef.current;
        const hasProj =
          currentProjId === TODO_PROJECT_ID || nextProjects.some((p) => p.id === currentProjId);
        const regularProjects = nextProjects.filter((p) => p.id !== TODO_PROJECT_ID);
        const nextProjId = hasProj
          ? currentProjId
          : regularProjects[0]?.id ?? nextProjects[0]?.id ?? DEFAULT_PROJECT_ID;
        if (nextProjId !== currentProjId) {
          setSelectedProjectId(nextProjId);
        }

        // 선택 상태 보정:
        // - 현재 노트가 선택되어 있지 않은 경우(빈 폴더 조회 등): 강제로 다른 폴더의 노트를 선택하지 않고 null 유지
        // - 현재 선택된 노트가 동기화 후에도 전체 노트 목록에 존재하면(검색/즐겨찾기/날짜/태그 필터 등 포함) 그대로 유지
        // - 원격에서 삭제되어 더 이상 존재하지 않는 경우에만 현재 폴더의 첫 일반 노트로 폴백
        const currentSelId = selectedIdRef.current;
        if (currentSelId !== null) {
          const stillExists =
            !isSystemGroupNote(currentSelId) && sortedNotes.some((n) => n.id === currentSelId);
          if (!stillExists) {
            const projectNotes = sortedNotes.filter(
              (n) => !isSystemGroupNote(n) && (n.projectId || DEFAULT_PROJECT_ID) === nextProjId,
            );
            setSelectedId(projectNotes[0]?.id ?? null);
          }
        }
      } else {
        setSyncError(res.error || 'Google Drive 동기화 중 오류가 발생했습니다.');
      }
    } catch (err: unknown) {
      if (!isSilent) {
        setSyncError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      setIsSyncing(false);
      isSyncingRef.current = false;
    }
  }, []);

  syncWithGoogleDriveRef.current = syncWithGoogleDrive;

  // --- Google Tasks 양방향 동기화 ---
  const [isTasksSyncing, setIsTasksSyncing] = useState(false);
  const [tasksSyncError, setTasksSyncError] = useState<string | null>(null);
  const lastTasksSyncAtRef = useRef(0);

  const syncGoogleTasks = useCallback(async (isSilent = true) => {
    if (!GoogleTasksService.isEnabled()) return null;
    if (isSilent && GoogleDriveService.isOffline()) return null;

    if (!isSilent) setIsTasksSyncing(true);
    lastTasksSyncAtRef.current = Date.now();
    try {
      const res = await GoogleTasksService.sync(() => notesRef.current, customHolidaysRef.current);
      if (!res) return null;
      setTasksSyncError(res.success ? null : res.error || 'Google Tasks 동기화 중 오류가 발생했습니다.');

      if (res.newNotes.length > 0 || res.locals.length > 0) {
        const holidays = customHolidaysRef.current;
        const now = Date.now();
        setNotes((prev) => {
          const applied = applyTaskSyncResult(prev, res.newNotes, res.locals, now, holidays);
          return applied.changed ? applied.notes : prev;
        });
      }
      return { imported: res.newNotes.length, pushed: res.pushedCount, error: res.error };
    } finally {
      if (!isSilent) setIsTasksSyncing(false);
    }
  }, []);

  // 앱에서 연결된 할일의 제목·기한·완료 상태가 바뀌면 2초 뒤 Google Tasks에 반영
  useEffect(() => {
    if (!ready || isPopoutWindow || !googleConnected || !googleConfig.tasksEnabled) return;
    const listIds = googleConfig.tasksListIds || [];
    if (listIds.length === 0 || !hasLocalTaskChanges(notes, listIds)) return;
    const timer = setTimeout(() => void syncGoogleTasks(true), 2000);
    return () => clearTimeout(timer);
  }, [notes, ready, isPopoutWindow, googleConnected, googleConfig.tasksEnabled, googleConfig.tasksListIds, syncGoogleTasks]);

  // Google 쪽 변경 가져오기: 시작 시 1회 + 창 포커스 복귀 + 온라인 복귀 + 폴링 주기 (최소 30초 간격)
  useEffect(() => {
    if (!ready || isPopoutWindow || !googleConnected || !googleConfig.tasksEnabled) return;
    if ((googleConfig.tasksListIds || []).length === 0) return;

    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastTasksSyncAtRef.current < 30_000) return;
      void syncGoogleTasks(true);
    };
    pull();

    window.addEventListener('focus', pull);
    document.addEventListener('visibilitychange', pull);
    window.addEventListener('online', pull);
    const intervalMs = googleConfig.autoSync ? googleConfig.pollingIntervalMs : 0;
    const interval = intervalMs && intervalMs > 0 ? setInterval(pull, Math.max(intervalMs, 30_000)) : null;

    return () => {
      if (interval) clearInterval(interval);
      window.removeEventListener('focus', pull);
      document.removeEventListener('visibilitychange', pull);
      window.removeEventListener('online', pull);
    };
  }, [
    ready,
    googleConnected,
    googleConfig.tasksEnabled,
    googleConfig.tasksListIds,
    googleConfig.autoSync,
    googleConfig.pollingIntervalMs,
    syncGoogleTasks,
  ]);

  const saveGoogleConfig = useCallback((patch: Partial<GoogleDriveConfig>) => {
    const updated = GoogleDriveService.saveConfig(patch);
    setGoogleConfigState(updated);
  }, []);

  const loginGoogle = useCallback(async () => {
    const res = await GoogleDriveService.login();
    if (res.success) {
      setGoogleConfigState(GoogleDriveService.getConfig());
      void syncWithGoogleDrive(false);
    }
    return res;
  }, [syncWithGoogleDrive]);

  const importMobileSyncCode = useCallback(
    async (code: string) => {
      const res = await GoogleDriveService.importMobileSyncCode(code);
      if (res.success) {
        setGoogleConfigState(GoogleDriveService.getConfig());
        void syncWithGoogleDrive(false);
      }
      return res;
    },
    [syncWithGoogleDrive],
  );

  const logoutGoogle = useCallback(() => {
    GoogleDriveService.logout();
    GoogleTasksService.reset();
    setTasksSyncError(null);
    setGoogleConfigState(GoogleDriveService.getConfig());
    // 동기화를 꺼도 이 기기의 데이터로 계속 사용 (환영 화면으로 돌아가지 않음)
    try {
      localStorage.setItem(LOCAL_MODE_STORAGE_KEY, '1');
    } catch {
      /* ignore */
    }
    setGuestMode(true);
    setSyncError(null);
  }, []);

  // Google Drive 자동 노트 동기화(초기 기동, focus/online, pollingIntervalMs)는 비활성화됨.
  // 자동 노트 동기화는 Supabase 클라우드로 통합되었으며, Google Drive는 수동 백업/1회 가져오기 전용으로 동작한다.

  const [googleSyncModalOpened, setGoogleSyncModalOpened] = useState(false);
  const openGoogleSyncModal = useCallback(() => setGoogleSyncModalOpened(true), []);
  const closeGoogleSyncModal = useCallback(() => setGoogleSyncModalOpened(false), []);

  // --- Supabase Auth & Cloud Sync ---
  const todoStatusLabelsRef = useRef(todoStatusLabels);
  todoStatusLabelsRef.current = todoStatusLabels;
  const customTodoStatusesRef = useRef(customTodoStatuses);
  customTodoStatusesRef.current = customTodoStatuses;

  const syncSupabaseNow = useCallback(async (isSilent = false) => {
    const user = supabaseUserRef.current;
    if (!user) return;
    if (isSupabaseSyncingRef.current) return;

    isSupabaseSyncingRef.current = true;
    if (!isSilent) setIsSupabaseSyncing(true);
    setSupabaseSyncError(null);

    const settingsKey = SupabaseService.settingsUpdatedAtStorageKey(user.id);

    try {
      // 1) 이전에 실패한 소프트 삭제를 먼저 재시도 (실패해도 동기화는 계속, 대기열은 유지)
      try {
        await SupabaseService.flushPendingDeletes(user.id);
      } catch {
        /* 다음 동기화에서 재시도 */
      }
      const pendingDeletes = SupabaseService.getPendingDeletes(user.id);

      // 2) 계정 전환 감지: 이 기기의 로컬 데이터가 다른 계정 것이면 새 계정으로 올리지 않고 원격 데이터로 교체
      const previousUserId = SupabaseService.getLastSyncedUserId();
      const accountSwitched = SupabaseService.isAccountSwitch(user.id, previousUserId);
      // 계정 전환 때는 로컬이 이 계정의 기준 데이터가 아니므로 커서와 관계없이 전체 pull
      const hasLocalData = notesRef.current.length > 0 && !accountSwitched;

      // 3) 증분 pull: 서버 시각(server_updated_at) 커서 이후 변경분만 받아 egress(전송량)를 줄인다.
      //    서버 시각이라 기기 시계 차이·늦게 올라온 오프라인 수정분도 놓치지 않는다.
      //    컬럼이 없으면(마이그레이션 전) 기기 시각 커서로 자동 전환된다 (24시간마다 전체 pull로 보정).
      const serverCursorScope = `supabase-srv.${user.id}`;
      const legacyCursorScope = `supabase.${user.id}`;
      const pullStartedAt = Date.now();
      const planFor = (column: 'server_updated_at' | 'updated_at') => {
        const scope = column === 'server_updated_at' ? serverCursorScope : legacyCursorScope;
        const prev = loadSyncCursor(scope);
        const plan =
          column === 'server_updated_at'
            ? planPull(prev, pullStartedAt, {
                hasLocalData,
                overlapMs: SERVER_CURSOR_OVERLAP_MS,
                fullResyncIntervalMs: SERVER_CURSOR_FULL_RESYNC_INTERVAL_MS,
              })
            : planPull(prev, pullStartedAt, { hasLocalData });
        return { scope, prev, ...plan };
      };
      // 컬럼이 없다고 최근 확인됐으면 처음부터 기기 시각 커서로 계획한다 (중복 요청 방지)
      let plan = planFor(SupabaseService.isServerCursorKnownUnavailable() ? 'updated_at' : 'server_updated_at');
      let remote = await SupabaseService.pullAll(user.id, {
        since: plan.since,
        cursorColumn: plan.scope === serverCursorScope ? 'server_updated_at' : 'updated_at',
      });
      if (remote.cursorColumn === 'updated_at' && plan.scope === serverCursorScope) {
        // 방금 컬럼이 없다는 걸 알았다: 서버 커서 계획으로 받은 결과를 버리고 기기 시각 커서로 다시 받는다
        const legacyPlan = planFor('updated_at');
        if (legacyPlan.since !== plan.since) {
          remote = await SupabaseService.pullAll(user.id, { since: legacyPlan.since, cursorColumn: 'updated_at' });
        }
        plan = legacyPlan;
      }
      const cursorScope = plan.scope;
      const prevCursor = plan.prev;
      const since = plan.since;
      const localSince = plan.localSince;
      // 삭제 대기 중인 항목은 원격에 살아 있어도 툼스톤으로 취급
      const remoteNotes = SupabaseService.maskPendingDeletedRows(remote.notes, pendingDeletes.notes);
      const remoteProjects = SupabaseService.maskPendingDeletedRows(remote.projects, pendingDeletes.projects);

      // 4) 이력(스냅샷)은 별도 테이블에서 서버 시각(server_at) 커서로 증분 수신
      //    서버가 시각을 매기므로 기기 시계 차이 보정용 전체 재동기화는 필요 없다
      const historyCursorScope = `supabase-history.${user.id}`;
      const prevHistoryCursor = loadSyncCursor(historyCursorScope);
      const { since: historySince } = planPull(prevHistoryCursor, pullStartedAt, {
        hasLocalData,
        overlapMs: SUPABASE_HISTORY_CURSOR_OVERLAP_MS,
        fullResyncIntervalMs: Number.POSITIVE_INFINITY,
      });
      const historyRows = await SupabaseService.pullNoteHistory(user.id, { since: historySince });
      // 로그아웃 후 게스트로 새로 만든 항목은 새 계정으로 가져간다
      const loggedOutAt = SupabaseService.getLoggedOutAt();
      if (accountSwitched && previousUserId) {
        const saved = SupabaseService.saveAccountSwitchBackup(previousUserId, {
          notes: notesRef.current,
          projects: projectsRef.current,
        });
        if (!saved) {
          // 백업 없이 로컬을 교체하면 이전 계정의 미전송 편집이 사라질 수 있으므로 중단
          throw new Error(
            '다른 계정으로 전환하기 전에 이 기기의 노트를 백업하지 못해 동기화를 중단했습니다. 이전 계정으로 다시 로그인해 동기화한 뒤 전환해주세요.',
          );
        }
      }

      const mergeWith = (localNotes: Note[], localProjects: Project[]) => {
        let carriedNotes = localNotes;
        let carriedProjects = localProjects;
        if (accountSwitched) {
          carriedProjects = SupabaseService.pickItemsCreatedAfter(localProjects, loggedOutAt);
          const keptProjectIds = new Set([
            ...carriedProjects.map((p) => p.id),
            ...remoteProjects.filter((r) => !r.deleted).map((r) => r.id),
          ]);
          // 이전 계정 폴더에 만든 게스트 노트는 기본 폴더로 옮겨 고아가 되지 않게 한다
          const guestNotes = SupabaseService.pickItemsCreatedAfter(localNotes, loggedOutAt);
          const keptNoteIds = new Set([
            ...guestNotes.map((n) => n.id),
            ...remoteNotes.filter((r) => !r.deleted).map((r) => r.id),
          ]);
          carriedNotes = guestNotes.map((n) => {
            if (!keptProjectIds.has(n.projectId || DEFAULT_PROJECT_ID)) {
              return { ...n, projectId: DEFAULT_PROJECT_ID, parentId: null };
            }
            if (n.parentId && !keptNoteIds.has(n.parentId)) {
              return { ...n, parentId: null };
            }
            return n;
          });
        }
        // 증분 병합: 응답에 없는 로컬 항목은 이 기기 시계로 마지막 동기화 이후 바뀐 것만 올린다
        const partialSince = since === null ? null : localSince;
        const noteMerge = SupabaseService.mergeNotesWithRemote(carriedNotes, remoteNotes, { partialSince });
        const projMerge = SupabaseService.mergeProjectsWithRemote(carriedProjects, remoteProjects, {
          partialSince,
        });
        const ensured = ensureTodoProjectAndGroups(projMerge.projects, noteMerge.notes);
        return {
          noteMerge,
          projMerge,
          sortedNotes: applyRemoteHistory(ensured.notes, historyRows).notes.sort(sortNotes),
          nextProjects: ensured.projects,
        };
      };

      const baseNotes = notesRef.current;
      const baseProjects = projectsRef.current;
      const { noteMerge, projMerge, sortedNotes, nextProjects } = mergeWith(baseNotes, baseProjects);

      isApplyingSupabaseRemoteRef.current = true;
      // 렌더 전에 큐에 쌓인 로컬 편집이 있으면 그 최신 상태 기준으로 다시 병합해 덮어쓰기를 막는다
      // 업데이터는 순수하게 유지한다. 저장은 커밋된 상태 기준으로 [notes]/[projects] 저장 effect
      // (doLocalSave / saveProjectsAsync / 볼트 저장)가 맡으므로, 재병합 결과와 저장 내용이 어긋나지 않는다.
      setNotes((prev) => (prev === baseNotes ? sortedNotes : mergeWith(prev, projectsRef.current).sortedNotes));
      setProjects((prev) => (prev === baseProjects ? nextProjects : mergeWith(notesRef.current, prev).nextProjects));

      // 설정 동기화 (todoStatusLabels / customTodoStatuses)
      const localSettingsUpdatedAt = (() => {
        if (accountSwitched) return 0;
        try {
          return Number(localStorage.getItem(settingsKey) || '0');
        } catch {
          return 0;
        }
      })();
      let nextLabels = todoStatusLabelsRef.current;
      let nextCustomStatuses = customTodoStatusesRef.current;
      if (remote.settings && !remote.settings.deleted && remote.settings.data) {
        const remoteUpdatedAt = Number(remote.settings.updated_at || remote.settings.data.updatedAt || 0);
        if (remoteUpdatedAt > localSettingsUpdatedAt) {
          if (remote.settings.data.todoStatusLabels) {
            nextLabels = normalizeTodoStatusLabels(remote.settings.data.todoStatusLabels);
            setTodoStatusLabels(nextLabels);
            saveTodoStatusLabels(nextLabels);
          }
          if (Array.isArray(remote.settings.data.customTodoStatuses)) {
            nextCustomStatuses = normalizeCustomTodoStatuses(remote.settings.data.customTodoStatuses);
            setCustomTodoStatuses(nextCustomStatuses);
            saveCustomTodoStatuses(nextCustomStatuses);
          }
          try {
            localStorage.setItem(settingsKey, String(remoteUpdatedAt));
          } catch {
            /* ignore */
          }
        }
      }

      // 로컬에만 있거나 더 최신인 변경사항 업로드
      if (noteMerge.toPush.length > 0) {
        await SupabaseService.upsertNotes(user.id, noteMerge.toPush, {
          historyBaselines: lastPushedNotesMapRef.current,
        });
      }
      if (noteMerge.removedSeedIds.length > 0) {
        await SupabaseService.softDeleteNotes(user.id, noteMerge.removedSeedIds);
      }
      if (projMerge.toPush.length > 0) {
        await SupabaseService.upsertProjects(user.id, projMerge.toPush);
      }
      if (!remote.settings) {
        await SupabaseService.upsertSettings(user.id, {
          todoStatusLabels: nextLabels,
          customTodoStatuses: nextCustomStatuses,
          updatedAt: Date.now(),
        });
      }

      // 방금 동기화한 기준 버전 기록 (불필요한 재업로드 방지)
      const noteMap = new Map<string, number>();
      for (const n of sortedNotes) noteMap.set(n.id, n.updatedAt);
      lastPushedNotesMapRef.current = noteMap;

      const projMap = new Map<string, number>();
      for (const p of nextProjects) projMap.set(p.id, p.updatedAt);
      lastPushedProjectsMapRef.current = projMap;

      lastPushedSettingsHashRef.current = JSON.stringify({
        todoStatusLabels: nextLabels,
        customTodoStatuses: nextCustomStatuses,
      });

      SupabaseService.setLastSyncedUserId(user.id);
      SupabaseService.clearLoggedOutAt();
      // pull·업로드가 모두 성공한 뒤에만 커서를 전진시킨다 (실패 시 다음 동기화에서 다시 받음)
      saveSyncCursor(
        cursorScope,
        advanceSyncCursor(prevCursor, {
          full: since === null,
          updatedAts: [...remote.notes, ...remote.projects].map((r) =>
            Number(remote.cursorColumn === 'server_updated_at' ? r.server_updated_at : r.updated_at),
          ),
          now: pullStartedAt,
        }),
      );
      saveSyncCursor(
        historyCursorScope,
        advanceSyncCursor(prevHistoryCursor, {
          full: historySince === null,
          updatedAts: historyRows.map((r) => Number(r.server_at)),
          now: pullStartedAt,
        }),
      );

      setLastSupabaseSyncedAt(Date.now());
    } catch (err) {
      const msg = SupabaseService.formatSupabaseError(err);
      setSupabaseSyncError(msg);
    } finally {
      setTimeout(() => {
        isApplyingSupabaseRemoteRef.current = false;
      }, 0);
      isSupabaseSyncingRef.current = false;
      setIsSupabaseSyncing(false);
    }
  }, []);

  const syncSupabaseNowRef = useRef(syncSupabaseNow);
  syncSupabaseNowRef.current = syncSupabaseNow;

  // Supabase Auth 상태 구독 (초기 로드 + config 변경 시 재구독)
  useEffect(() => {
    if (!supabaseConfigured) {
      setSupabaseUser(null);
      return;
    }
    let mounted = true;
    let lastUid: string | null = null;

    void SupabaseService.getCurrentUser().then((user) => {
      if (!mounted) return;
      setSupabaseUser(user);
      if (user && user.id !== lastUid) {
        lastUid = user.id;
        supabaseUserRef.current = user;
        if (ready && !isPopoutWindow) {
          void syncSupabaseNowRef.current(true);
        }
      }
    });

    const unsub = SupabaseService.onAuthStateChange((user) => {
      if (!mounted) return;
      setSupabaseUser(user);
      if (user && user.id !== lastUid) {
        lastUid = user.id;
        supabaseUserRef.current = user;
        void syncSupabaseNowRef.current(true);
      } else if (!user) {
        lastUid = null;
      }
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [supabaseConfigured, ready, isPopoutWindow]);

  // 로컬 변경(notes, projects, todoStatusLabels) 시 디바운스(2초)하여 Supabase로 푸시
  useEffect(() => {
    if (!ready || isPopoutWindow || !supabaseUser || isApplyingSupabaseRemoteRef.current) return;

    const timer = setTimeout(async () => {
      const user = supabaseUserRef.current;
      if (!user || isApplyingSupabaseRemoteRef.current || isSupabaseSyncingRef.current) return;
      // 이 계정으로 전체 동기화가 한 번도 성공하지 않았다면(계정 전환 직후 등) 증분 푸시를 하지 않는다.
      // 그렇지 않으면 이전 계정의 로컬 노트가 새 계정으로 올라갈 수 있다.
      if (SupabaseService.getLastSyncedUserId() !== user.id) return;

      const changedNotes = notes.filter((n) => lastPushedNotesMapRef.current.get(n.id) !== n.updatedAt);
      const changedProjects = projects.filter(
        (p) => lastPushedProjectsMapRef.current.get(p.id) !== p.updatedAt,
      );
      const settingsPayload = {
        todoStatusLabels,
        customTodoStatuses,
      };
      const settingsHash = JSON.stringify(settingsPayload);
      const settingsChanged = settingsHash !== lastPushedSettingsHashRef.current;

      if (changedNotes.length === 0 && changedProjects.length === 0 && !settingsChanged) return;

      try {
        if (changedNotes.length > 0) {
          await SupabaseService.upsertNotes(user.id, changedNotes, {
            historyBaselines: lastPushedNotesMapRef.current,
          });
          for (const n of changedNotes) {
            lastPushedNotesMapRef.current.set(n.id, n.updatedAt);
          }
        }
        if (changedProjects.length > 0) {
          await SupabaseService.upsertProjects(user.id, changedProjects);
          for (const p of changedProjects) {
            lastPushedProjectsMapRef.current.set(p.id, p.updatedAt);
          }
        }
        if (settingsChanged) {
          const now = Date.now();
          await SupabaseService.upsertSettings(user.id, { ...settingsPayload, updatedAt: now });
          lastPushedSettingsHashRef.current = settingsHash;
          try {
            localStorage.setItem(SupabaseService.settingsUpdatedAtStorageKey(user.id), String(now));
          } catch {
            /* ignore */
          }
        }
        setLastSupabaseSyncedAt(Date.now());
        setSupabaseSyncError(null);
      } catch (err) {
        setSupabaseSyncError(SupabaseService.formatSupabaseError(err));
      }
    }, 2000);

    return () => clearTimeout(timer);
  }, [notes, projects, todoStatusLabels, customTodoStatuses, ready, isPopoutWindow, supabaseUser]);

  // Supabase 자동 동기화: 창 포커스 / 탭 활성화 / 온라인 복귀 / 5분 주기
  // 포커스·탭 전환이 연달아 일어나도 최소 30초 간격으로만 동기화한다 (egress 절감)
  useEffect(() => {
    if (!ready || isPopoutWindow || !supabaseUser) return;

    const gate = createMinGapGate(SUPABASE_EVENT_SYNC_MIN_GAP_MS);
    const syncIfVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!gate.tryPass()) return;
      void syncSupabaseNowRef.current(true);
    };
    const onFocus = syncIfVisible;
    const onVisibility = syncIfVisible;
    const onOnline = syncIfVisible;

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    const interval = setInterval(syncIfVisible, SUPABASE_AUTO_SYNC_INTERVAL_MS);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [ready, isPopoutWindow, supabaseUser]);

  const saveSupabaseConfig = useCallback((url: string, anonKey: string) => {
    const cfg = SupabaseService.saveSupabaseConfig(url, anonKey);
    setSupabaseConfigured(cfg !== null);
  }, []);

  const loginSupabaseEmail = useCallback(async (email: string, password: string) => {
    const res = await SupabaseService.signInWithEmail(email, password);
    if (res.success && res.user) {
      setSupabaseUser(res.user);
      supabaseUserRef.current = res.user;
      void syncSupabaseNowRef.current(true);
    }
    return { success: res.success, error: res.error };
  }, []);

  const signUpSupabaseEmail = useCallback(async (email: string, password: string, name?: string) => {
    const res = await SupabaseService.signUpWithEmail(email, password, name);
    if (res.success && res.user && !res.needsEmailConfirmation) {
      setSupabaseUser(res.user);
      supabaseUserRef.current = res.user;
      void syncSupabaseNowRef.current(true);
    }
    return {
      success: res.success,
      needsEmailConfirmation: res.needsEmailConfirmation,
      alreadyRegistered: res.alreadyRegistered,
      error: res.error,
    };
  }, []);

  const resendSupabaseConfirmation = useCallback(async (email: string) => {
    const res = await SupabaseService.resendSignupConfirmation(email);
    return { success: res.success, error: res.error };
  }, []);

  const loginSupabaseMagicLink = useCallback(async (email: string) => {
    const res = await SupabaseService.signInWithMagicLink(email);
    return { success: res.success, error: res.error };
  }, []);

  const loginSupabaseGoogle = useCallback(async () => {
    const res = await SupabaseService.signInWithGoogle();
    if (res.success && res.user) {
      setSupabaseUser(res.user);
      supabaseUserRef.current = res.user;
      void syncSupabaseNowRef.current(true);
    }
    return { success: res.success, error: res.error };
  }, []);

  const logoutSupabase = useCallback(async () => {
    // 로그아웃 전에 아직 올라가지 않은 변경을 최대한 올려 둔다 (다른 계정 로그인 시 로컬은 원격으로 교체되므로)
    const user = supabaseUserRef.current;
    if (user && SupabaseService.getLastSyncedUserId() === user.id) {
      try {
        const changedNotes = notesRef.current.filter(
          (n) => lastPushedNotesMapRef.current.get(n.id) !== n.updatedAt,
        );
        const changedProjects = projectsRef.current.filter(
          (p) => lastPushedProjectsMapRef.current.get(p.id) !== p.updatedAt,
        );
        await SupabaseService.flushPendingDeletes(user.id);
        if (changedNotes.length > 0) await SupabaseService.upsertNotes(user.id, changedNotes);
        if (changedProjects.length > 0) await SupabaseService.upsertProjects(user.id, changedProjects);
      } catch {
        /* 오프라인 등: 로컬 데이터는 그대로 남고, 같은 계정으로 다시 로그인하면 병합된다 */
      }
    }
    await SupabaseService.signOut();
    SupabaseService.setLoggedOutAt(Date.now());
    setSupabaseUser(null);
    supabaseUserRef.current = null;
    lastPushedNotesMapRef.current.clear();
    lastPushedProjectsMapRef.current.clear();
    lastPushedSettingsHashRef.current = '';
    setLastSupabaseSyncedAt(null);
    setSupabaseSyncError(null);
    // 로그아웃 시 기존 Google Drive 동기화도 함께 해제하여 로컬 모드로 전환 (아이콘/UI가 재로그인을 유도)
    GoogleDriveService.logout();
    setGoogleConfigState(GoogleDriveService.getConfig());
    try {
      localStorage.setItem(LOCAL_MODE_STORAGE_KEY, '1');
    } catch {
      /* ignore */
    }
    setGuestMode(true);
  }, []);

  const addAttachment = useCallback(
    (noteId: string, attachment: NoteAttachment) => {
      mutate(noteId, (n) => ({
        ...n,
        attachments: [...(n.attachments || []), attachment],
      }));
    },
    [mutate]
  );

  const removeAttachment = useCallback(
    async (noteId: string, attachmentId: string) => {
      const targetNote = notes.find((n) => n.id === noteId);
      const att = targetNote?.attachments?.find((a) => a.id === attachmentId);
      if (att && att.storagePath) {
        try {
          await GoogleDriveService.deleteAttachment(att.storagePath);
        } catch (e) {
          console.warn('[GoogleDrive] 첨부파일 삭제 예외:', e);
        }
      }
      mutate(noteId, (n) => {
        const nextAttachments = (n.attachments || []).filter((a) => a.id !== attachmentId);
        const nextContent = att ? markAttachmentDeletedInContent(n.content, att) : n.content;
        return {
          ...n,
          content: nextContent,
          attachments: nextAttachments,
        };
      });
    },
    [notes, mutate]
  );

  const [geminiModalOpened, setGeminiModalOpened] = useState(false);
  const [geminiModalTab, setGeminiModalTab] = useState<'clipboard' | 'prompt' | 'settings'>('clipboard');

  const openGeminiModal = useCallback((tab: 'clipboard' | 'prompt' | 'settings' = 'clipboard') => {
    setGeminiModalTab(tab);
    setGeminiModalOpened(true);
  }, []);

  const closeGeminiModal = useCallback(() => {
    setGeminiModalOpened(false);
  }, []);

  const createQuickNote = useCallback(
    async (params: { title: string; markdown: string }): Promise<string> => {
      const headless = await getHeadless();
      const blocks = params.markdown.trim()
        ? await headless.toBlocks(params.markdown)
        : [{ type: 'paragraph', content: '' }];
      const contentJson = JSON.stringify(blocks);
      const projectId =
        selectedProjectIdRef.current && selectedProjectIdRef.current !== TODO_PROJECT_ID
          ? selectedProjectIdRef.current
          : projects.find((p) => p.id !== TODO_PROJECT_ID)?.id ?? DEFAULT_PROJECT_ID;
      const title = params.title.trim() || '새 노트';
      const n = createEmptyNote({
        title,
        projectId,
        content: contentJson,
        tags: extractHashtags(title, contentJson),
      });
      setNotes((prev) => [n, ...prev]);
      queueNoteSync(n);
      broadcastNoteUpsert(n);
      return n.id;
    },
    [projects, queueNoteSync, broadcastNoteUpsert]
  );

  const createNoteFromGemini = useCallback(
    async (params: { title?: string; markdown: string; prompt?: string }): Promise<string> => {
      const headless = await getHeadless();
      const extracted = GeminiService.extractTitleAndContent(params.markdown);
      const noteTitle = params.title?.trim() || extracted.title || 'Gemini AI 노트';
      const bodyMarkdown = extracted.markdownBody;

      // 마크다운을 BlockNote 블록으로 파싱
      const blocks = await headless.toBlocks(bodyMarkdown);
      const contentJson = JSON.stringify(blocks);

      // 1. "Gemini AI" 프로젝트 찾기 (또는 자동 생성)
      let geminiProj = projects.find(
        (p) =>
          p.name.trim().toLowerCase() === 'gemini ai' ||
          p.name.trim().toLowerCase() === 'ai notes' ||
          p.name.trim() === 'Gemini AI'
      );
      let geminiProjId = geminiProj?.id;

      if (!geminiProj) {
        geminiProjId = createProjectId();
        const newProj: Project = {
          id: geminiProjId,
          name: 'Gemini AI',
          icon: '✨',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        setProjects((prev) => [...prev, newProj]);
        queueProjectSync(newProj);
        geminiProj = newProj;
      }

      // 2. 태그 추출 및 기본 태그 결합
      const autoTags = extractHashtagsFromText(bodyMarkdown);
      const combinedTags = Array.from(new Set(['gemini', 'ai', ...autoTags]));

      // 3. 새 노트 생성
      const newNote = createEmptyNote({
        title: noteTitle,
        projectId: geminiProjId,
        parentId: null,
        color: 'purple',
      });
      newNote.content = contentJson;
      newNote.tags = combinedTags;

      setNotes((prev) => [newNote, ...prev]);
      queueNoteSync(newNote);
      broadcastNoteUpsert(newNote);

      // 프로젝트 및 노트 선택 전환
      setSelectedProjectId(geminiProjId!);
      setSelectedDate(null);
      select(newNote.id);

      return newNote.id;
    },
    [projects, queueProjectSync, queueNoteSync, select, broadcastNoteUpsert]
  );

  const createNoteFromClipboard = useCallback(async (): Promise<{ success: boolean; noteId?: string; error?: string }> => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        return { success: false, error: '클립보드에 복사된 텍스트가 없습니다.' };
      }
      const noteId = await createNoteFromGemini({ markdown: text });
      return { success: true, noteId };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, error: `클립보드 접근 실패: ${msg}` };
    }
  }, [createNoteFromGemini]);

  const createTodosFromChecklist = useCallback(
    (sourceNote: Note, items: ExtractedChecklistItem[]) => {
      // 1. 할일관리 프로젝트 및 상위 그룹 보장
      const ensured = ensureTodoProjectAndGroups(projectsRef.current, notesRef.current);
      if (ensured.created) {
        setProjects(ensured.projects);
        ensured.projects.forEach((p) => {
          if (p.id === TODO_PROJECT_ID) queueProjectSync(p);
        });
        ensured.notes.forEach((n) => {
          if (n.systemGroupType) queueNoteSync(n);
        });
      }

      // 2. 할일 노트들 생성 및 이미 등록된 할일 노트 업데이트
      const { newNotes, updatedNotes, updatedCount, duplicateCount } = createTodoNotes(
        sourceNote,
        items,
        ensured.notes,
      );
      if (newNotes.length > 0 || updatedNotes.length > 0) {
        const updatedMap = new Map(updatedNotes.map((n) => [n.id, n]));
        setNotes((prev) => {
          const existingIds = new Set(prev.map((n) => n.id));
          const missingGroupNotes = ensured.notes.filter((n) => !existingIds.has(n.id));
          const mergedPrev = prev.map((n) => updatedMap.get(n.id) || n);
          return [...newNotes, ...missingGroupNotes, ...mergedPrev];
        });
        newNotes.forEach((n) => {
          queueNoteSync(n);
          broadcastNoteUpsert(n);
        });
        updatedNotes.forEach((n) => {
          queueNoteSync(n);
          broadcastNoteUpsert(n);
        });
      }
      return { createdCount: newNotes.length, updatedCount, duplicateCount };
    },
    [queueProjectSync, queueNoteSync, broadcastNoteUpsert],
  );

  const changeTodoStatus = useCallback(
    (todoNoteId: string, newStatus: TodoStatus, moveToGroupRoot = false) => {
      markTaskAsRead(todoNoteId);
      setNotes((prev) => {
        const todoNote = prev.find((n) => n.id === todoNoteId);
        if (!todoNote) return prev;
        // 시스템 그룹 노트(Doing, To Do, Done, Drop)는 상태를 변경할 수 없음
        if (isSystemGroupNote(todoNote)) return prev;
        // 이미 해당 상태이고 그룹 루트 이동 요청이 아니면 불필요한 재연산 방지
        const currentStatus = getEffectiveTodoStatus(todoNote, prev);
        const targetGroupId = STATUS_TO_GROUP_ID[newStatus] ?? TODO_GROUP_TODO_ID;
        if (
          currentStatus === newStatus &&
          (!moveToGroupRoot || todoNote.parentId === targetGroupId) &&
          todoNote.todoMeta?.status === newStatus
        ) {
          return prev;
        }

        const { updatedNotes, changedNoteIds } = syncTodoStatusToSourceNote(
          todoNote,
          newStatus,
          prev,
          { moveToGroupRoot },
        );
        const changedSet = new Set(changedNoteIds);
        updatedNotes.forEach((n) => {
          if (changedSet.has(n.id)) {
            queueNoteSync(n);
            broadcastNoteUpsert(n);
            if (n.projectId === TODO_PROJECT_ID && n.reminder) {
              syncNoteReminderWithCalendar(n, n.reminder.calendarEventId);
            }
          }
        });
        return updatedNotes;
      });
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  const deleteCustomTodoStatus = useCallback(
    (status: TodoStatus) => {
      if (isBuiltinTodoStatus(status)) return;
      setCustomTodoStatuses((prev) => {
        const next = prev.filter((s) => s.id !== status);
        saveCustomTodoStatuses(next);
        return next;
      });
      setTodoStatusLabels((prev) => {
        if (!(status in prev)) return prev;
        const next = { ...prev };
        delete next[status];
        saveTodoStatusLabels(next);
        return next;
      });
      setNotes((prev) => {
        const targets = prev.filter(
          (n) =>
            n.projectId === TODO_PROJECT_ID &&
            !isSystemGroupNote(n) &&
            getEffectiveTodoStatus(n, prev) === status
        );
        if (targets.length === 0) return prev;
        let currentNotes = prev;
        const allChangedIds = new Set<string>();
        for (const t of targets) {
          const latest = currentNotes.find((n) => n.id === t.id);
          if (!latest || getEffectiveTodoStatus(latest, currentNotes) !== status) continue;
          const { updatedNotes, changedNoteIds } = syncTodoStatusToSourceNote(
            latest,
            'todo',
            currentNotes,
            { moveToGroupRoot: true }
          );
          currentNotes = updatedNotes;
          changedNoteIds.forEach((id) => allChangedIds.add(id));
        }
        if (allChangedIds.size === 0) return prev;
        currentNotes.forEach((n) => {
          if (allChangedIds.has(n.id)) {
            queueNoteSync(n);
            broadcastNoteUpsert(n);
            if (n.projectId === TODO_PROJECT_ID && n.reminder) {
              syncNoteReminderWithCalendar(n, n.reminder.calendarEventId);
            }
          }
        });
        return currentNotes;
      });
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert],
  );

  // --- 플래너(Schedule) 전용 액션 ---
  const openPlannerView = useCallback(() => {
    setShowFavoriteOnly(false);
    setActiveTag(null);
    setSelectedDate(null);
    setSelectedProjectId(TODO_PROJECT_ID);
    setWorkspaceView('todos');
    setTodoViewModeState('timeline');
    try {
      localStorage.setItem(TODO_VIEW_MODE_STORAGE_KEY, 'timeline');
    } catch {
      /* ignore */
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bullsnote:mobile-open-list'));
    }
  }, []);

  const closePlannerView = useCallback(() => {
    setWorkspaceView('notes');
  }, []);

  const setTodoViewMode = useCallback((mode: TodoViewMode) => {
    setTodoViewModeState(mode);
    try {
      localStorage.setItem(TODO_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      /* ignore */
    }
  }, []);

  const openToday = useCallback(() => {
    setShowFavoriteOnly(false);
    setActiveTag(null);
    setSelectedDate(null);
    setWorkspaceView('today');
  }, []);

  const openTodos = useCallback(
    (mode?: TodoViewMode) => {
      setShowFavoriteOnly(false);
      setActiveTag(null);
      setSelectedDate(null);
      setWorkspaceView('todos');
      if (mode) setTodoViewMode(mode);
    },
    [setTodoViewMode]
  );

  const openQuickCapture = useCallback((initialText?: string) => {
    setQuickCaptureInitialText(initialText ?? '');
    setQuickCaptureOpened(true);
  }, []);
  const closeQuickCapture = useCallback(() => setQuickCaptureOpened(false), []);

  const addCustomHoliday = useCallback((date: string, name: string) => {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const cleanName = name.trim() || '사용자 지정 휴일';
    setCustomHolidays((prev) => {
      const filtered = prev.filter((h) => h.date !== date);
      const next = [...filtered, { date, name: cleanName }].sort((a, b) =>
        a.date.localeCompare(b.date)
      );
      saveCustomHolidays(next);
      return next;
    });
  }, []);

  const removeCustomHoliday = useCallback((date: string) => {
    setCustomHolidays((prev) => {
      const next = prev.filter((h) => h.date !== date);
      saveCustomHolidays(next);
      return next;
    });
  }, []);

  /**
   * 작업(Task)의 시작일·소요일(Working Days)·마감일(Due Date) 변경 및 Due Date 오전 09:00 자동 알림 등록
   */
  const updateTaskSchedule = useCallback(
    (
      noteId: string,
      patch: SchedulePatchInput,
      options?: { autoReminder?: boolean }
    ) => {
      const autoReminder = options?.autoReminder !== false;
      setNotes((prev) =>
        prev.map((n) => {
          if (n.id !== noteId || isSystemGroupNote(n)) return n;

          const effectiveStatus = getEffectiveTodoStatus(n, prev);
          const fallbackStart = toIsoDateLocal(new Date(n.createdAt || Date.now()));
          const resolved = resolveTaskSchedulePatch(
            n.todoMeta,
            patch,
            fallbackStart,
            customHolidaysRef.current
          );

          const nextTodoMeta = {
            ...(n.todoMeta || { status: effectiveStatus }),
            status: n.todoMeta?.status || effectiveStatus,
            startDate: resolved.startDate,
            dueDate: resolved.dueDate,
            durationDays: resolved.durationDays,
            useWorkingDays: resolved.useWorkingDays,
            progress:
              resolved.progress !== null && resolved.progress !== undefined
                ? resolved.progress
                : n.todoMeta?.progress ?? null,
          };

          const prevEventId = n.reminder?.calendarEventId ?? null;
          const prevDueDate = n.todoMeta?.dueDate ?? null;
          let nextReminder = n.reminder ?? null;

          // Due Date가 지정되거나 변경된 경우 오전 09:00 자동 알림 등록/갱신
          if (
            autoReminder &&
            resolved.dueDate &&
            (patch.dueDate !== undefined ||
              patch.startDate !== undefined ||
              patch.durationDays !== undefined ||
              patch.useWorkingDays !== undefined ||
              resolved.dueDate !== prevDueDate ||
              !n.reminder)
          ) {
            nextReminder = buildDueDateMorningReminder(
              resolved.dueDate,
              n.reminder,
              effectiveStatus
            );
          }

          const updated: Note = {
            ...n,
            todoMeta: nextTodoMeta,
            reminder: nextReminder,
            updatedAt: Date.now(),
          };

          queueNoteSync(updated);
          broadcastNoteUpsert(updated);
          if (nextReminder && (nextReminder.targetAt !== n.reminder?.targetAt || !n.reminder)) {
            syncNoteReminderWithCalendar(updated, prevEventId);
          }
          return updated;
        })
      );
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert]
  );

  /**
   * 플래너에서 새 일정 작업(Task) 직접 생성 (Due Date 09:00 자동 알림 연동 포함)
   */
  const createPlannerTask = useCallback(
    (params: {
      id?: string;
      title: string;
      parentId?: string | null;
      status?: TodoStatus;
      startDate?: string;
      durationDays?: number;
      dueDate?: string;
      useWorkingDays?: boolean;
      color?: string;
      reminderAt?: number | null;
      memo?: string;
      tags?: string[];
      clipUrl?: string;
      withoutSchedule?: boolean;
      select?: boolean;
    }): string => {
      if (params.id && notesRef.current.some((n) => n.id === params.id)) {
        return params.id;
      }
      const status: TodoStatus = params.status || 'todo';
      const parentId =
        params.parentId && !isSystemGroupNote(params.parentId)
          ? params.parentId
          : STATUS_TO_GROUP_ID[status] || TODO_GROUP_TODO_ID;

      const useWorkingDays = params.useWorkingDays !== false;
      const defaultStart = snapToWorkingDay(
        params.startDate || getTodayIsoStr(),
        useWorkingDays,
        customHolidaysRef.current,
        1
      );
      const resolved = buildNewTaskSchedule(
        { startDate: defaultStart, dueDate: params.dueDate, durationDays: params.durationDays, useWorkingDays },
        defaultStart,
        customHolidaysRef.current
      );

      let taskColor = params.color || 'orange';
      if (!params.color && parentId && !isSystemGroupNote(parentId)) {
        const pNote = notesRef.current.find((x) => x.id === parentId);
        if (pNote?.color) taskColor = pNote.color;
      }

      const reminder = params.withoutSchedule
        ? null
        : params.reminderAt != null
          ? { targetAt: params.reminderAt, repeat: 'none' as const, dismissed: false, syncToCalendar: true }
          : buildDueDateMorningReminder(resolved.dueDate, null, status);

      const rawMemo = params.memo ?? '';
      const newNote = createEmptyNote({
        ...(params.id ? { id: params.id } : {}),
        title: params.title.trim() || '새 일정 작업',
        projectId: TODO_PROJECT_ID,
        parentId,
        color: taskColor,
        tags: Array.from(new Set(['일정', status, ...(params.tags ?? [])])),
        ...(params.clipUrl ? { clipUrl: params.clipUrl } : {}),
        reminder,
        todoMeta: params.withoutSchedule
          ? { status, progress: 0 }
          : {
              status,
              startDate: resolved.startDate,
              dueDate: resolved.dueDate,
              durationDays: resolved.durationDays,
              useWorkingDays: resolved.useWorkingDays,
              progress: status === 'done' ? 100 : status === 'doing' ? 50 : 0,
            },
        content: JSON.stringify([
          {
            type: 'paragraph',
            content: rawMemo,
          },
        ]),
      });

      setNotes((prev) => [newNote, ...prev]);
      if (params.select !== false) setSelectedId(newNote.id);
      queueNoteSync(newNote);
      broadcastNoteUpsert(newNote);
      syncNoteReminderWithCalendar(newNote, null);

      if (rawMemo && /(\n|(?:^|\s)-\s|\[[^\]]+\]\([^)]+\)|^#)/m.test(rawMemo)) {
        void getHeadless()
          .then((headless) => headless.toBlocks(rawMemo))
          .then((blocks) => {
            const richJson = JSON.stringify(blocks);
            const updatedAt = Date.now();
            setNotes((prev) =>
              prev.map((n) => (n.id === newNote.id ? { ...n, content: richJson, updatedAt } : n))
            );
            const updatedNote: Note = { ...newNote, content: richJson, updatedAt };
            queueNoteSync(updatedNote);
            broadcastNoteUpsert(updatedNote);
          })
          .catch(() => {
            /* fallback paragraph already saved */
          });
      }

      return newNote.id;
    },
    [queueNoteSync, syncNoteReminderWithCalendar, broadcastNoteUpsert]
  );

  const startLocal = useCallback(() => {
    try {
      localStorage.setItem(LOCAL_MODE_STORAGE_KEY, '1');
    } catch {
      /* 저장 불가 환경에서도 이번 실행은 로컬 모드로 진행 */
    }
    setGuestMode(true);
    const hasTodos = notesRef.current.some((n) => n.projectId === TODO_PROJECT_ID && !isSystemGroupNote(n));
    if (hasTodos) return;
    const today = getTodayIsoStr();
    createPlannerTask({
      id: 'seed-todo-1',
      title: '빠른 입력(⌘N)으로 할일 하나 추가해 보기',
      startDate: today,
      dueDate: today,
      useWorkingDays: false,
      memo: '"내일 3시 보고서 #업무"처럼 쓰면 날짜·시각·태그를 알아서 읽어요.',
    });
    createPlannerTask({
      id: 'seed-todo-2',
      title: '할일 화면에서 목록·보드·타임라인 바꿔 보기',
      startDate: addCalendarDays(today, 1),
      dueDate: addCalendarDays(today, 1),
      useWorkingDays: false,
      memo: '사이드바의 "할일"을 누르고 오른쪽 위에서 보기를 바꿔요.',
    });
    createPlannerTask({
      id: 'seed-todo-3',
      title: '노트 체크리스트를 할일로 연결해 보기',
      startDate: today,
      dueDate: addCalendarDays(today, 5),
      useWorkingDays: false,
      memo: '노트의 체크박스 옆 "+ 할일로"를 누르면 할일과 연결돼요.',
    });
  }, [createPlannerTask]);
  const enterGuestMode = startLocal;

  /**
   * 날짜 노트(Daily Note/YYYY-MM/YYYY-MM-DD)를 찾거나 계획표 템플릿으로 만든다. 선택·폴더는 바꾸지 않는다.
   * transform이 있으면 본문(새 노트면 템플릿)에 적용해 저장한다.
   */
  const upsertDailyNote = useCallback(
    (dateStr: string, transform?: (content: string) => string): { id: string; projectId: string } => {
      const allNotes = notesRef.current;
      const monthStr = dateStr.slice(0, 7);

      // 1. "Daily Note" 폴더 찾기 (또는 생성)
      let dailyProj = projects.find(isDailyNoteProject);
      if (!dailyProj) {
        const newProj: Project = {
          id: createProjectId(),
          name: 'Daily Note',
          icon: '📅',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        setProjects((prev) => [...prev, newProj]);
        queueProjectSync(newProj);
        dailyProj = newProj;
      }
      const dailyProjId = dailyProj.id;

      // 2. 날짜 노트가 있으면 (필요 시) 본문만 갱신
      const dayNote = allNotes.find(
        (n) => (n.projectId || DEFAULT_PROJECT_ID) === dailyProjId && n.title.trim() === dateStr
      );
      if (dayNote) {
        if (transform) updateContent(dayNote.id, transform(dayNote.content));
        return { id: dayNote.id, projectId: dailyProjId };
      }

      // 3. YYYY-MM 월 노트 찾기 (또는 생성)
      const created: Note[] = [];
      let monthNote = allNotes.find(
        (n) =>
          (n.projectId || DEFAULT_PROJECT_ID) === dailyProjId &&
          n.parentId === null &&
          n.title.trim() === monthStr
      );
      if (!monthNote) {
        monthNote = createEmptyNote({ title: monthStr, projectId: dailyProjId, parentId: null, color: 'purple' });
        created.push(monthNote);
      }

      // 4. 계획표 템플릿: 그 날짜의 "오늘 할 일" 제목으로 오늘 순서를 미리 채움
      const board = getTodayBoard(
        buildTaskItems(allNotes, computeEffectivePlannerMap(allNotes, customHolidaysRef.current)),
        allNotes,
        dateStr
      );
      const templateJson = JSON.stringify(
        buildDailyNoteBlocks(board.tasks.map((t) => t.note.title || '제목 없음'))
      );
      const content = transform ? transform(templateJson) : templateJson;

      // 타겟 날짜의 정오를 생성 시각으로 지정 (날짜별 작성 노트 집계와 일치)
      const targetDate = new Date(`${dateStr}T12:00:00`);
      const dayNoteNew = createEmptyNote({
        title: dateStr,
        projectId: dailyProjId,
        parentId: monthNote.id,
        color: 'blue',
        content,
        tags: extractHashtags(dateStr, content),
        createdAt: isNaN(targetDate.getTime()) ? Date.now() : targetDate.getTime(),
        updatedAt: Date.now(),
      });
      created.push(dayNoteNew);
      setNotes((prev) => [...created.slice().reverse(), ...prev]);
      created.forEach((n) => {
        queueNoteSync(n);
        broadcastNoteUpsert(n);
      });
      return { id: dayNoteNew.id, projectId: dailyProjId };
    },
    [projects, queueProjectSync, queueNoteSync, updateContent, broadcastNoteUpsert]
  );

  /** 노트 화면에서 날짜 노트를 연다 (폴더·선택 이동) */
  const openOrCreateDailyNote = useCallback(
    (targetDateStr?: string): string => {
      const { id, projectId } = upsertDailyNote(targetDateStr || formatDateIso(new Date()));
      setSelectedProjectId(projectId);
      setSelectedDate(null);
      select(id);
      return id;
    },
    [upsertDailyNote, select]
  );

  /** 오늘 화면용: 날짜 노트를 찾거나 만들되 선택은 바꾸지 않는다 */
  const ensureDailyNote = useCallback((dateStr: string): string => upsertDailyNote(dateStr).id, [upsertDailyNote]);

  /** 빠른 입력 "오늘 노트": 실제 오늘 노트의 메모 칸에 줄들을 붙인다 */
  const appendToDailyNote = useCallback(
    (lines: string[]): string =>
      upsertDailyNote(formatDateIso(new Date()), (c) => appendToDailyMemo(c, lines)).id,
    [upsertDailyNote]
  );

  const saveDailyBriefing = useCallback(
    (dateStr: string, lines: string[]): string => upsertDailyNote(dateStr, (c) => writeDailyBriefing(c, lines)).id,
    [upsertDailyNote]
  );

  // Chrome Clipper Extension에서 전달된 클립 수신
  useEffect(() => {
    if (isPopoutWindow) return;
    const clipper = window.bullsNote?.clipper;
    if (!clipper?.onClip) return;

    const unsubscribe = clipper.onClip(async (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const normalizedTags = Array.isArray(payload.tags)
        ? Array.from(new Set(payload.tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean)))
        : [];
      const rawUrl = payload.url?.trim() || '';
      const normalizedUrl = normalizeClipUrl(rawUrl);

      if (payload.mode === 'todo') {
        const parsed = parseQuickCapture(payload.quickCaptureText || payload.title || '웹 할일', new Date());
        const params = toTaskParams(parsed);
        const mergedTags = Array.from(new Set([...params.tags, ...normalizedTags]));
        const memoParts = [
          params.memo,
          rawUrl ? `[출처](${rawUrl})` : '',
          payload.content?.trim() || '',
        ].filter(Boolean);
        const memoMarkdown = memoParts.join('\n\n');

        if (payload.updateExisting !== false && normalizedUrl) {
          const existingTodo = notesRef.current.find(
            (n) =>
              n.projectId === TODO_PROJECT_ID &&
              !isSystemGroupNote(n) &&
              (n.clipUrl === normalizedUrl || (n.content || '').includes(normalizedUrl))
          );
          if (existingTodo) {
            let todoContentJson = JSON.stringify([{ type: 'paragraph', content: memoMarkdown }]);
            try {
              const headless = await getHeadless();
              const blocks = await headless.toBlocks(memoMarkdown);
              todoContentJson = JSON.stringify(blocks);
            } catch {
              /* fallback paragraph */
            }
            const updatedTodo: Note = {
              ...existingTodo,
              title: params.title || existingTodo.title,
              content: todoContentJson,
              tags: Array.from(new Set([...(existingTodo.tags || []), ...mergedTags])),
              clipUrl: normalizedUrl,
              updatedAt: Date.now(),
            };
            setNotes((prev) => prev.map((n) => (n.id === existingTodo.id ? updatedTodo : n)));
            queueNoteSync(updatedTodo);
            broadcastNoteUpsert(updatedTodo);
            return;
          }
        }

        createPlannerTask({
          ...params,
          tags: mergedTags,
          memo: memoMarkdown,
          clipUrl: normalizedUrl || undefined,
          select: false,
        });
        return;
      }

      if (payload.mode === 'daily') {
        const title = payload.title?.trim() || '';
        const headerLine = title && rawUrl ? `[${title}](${rawUrl})` : title || rawUrl || '웹 클립';
        const contentLines = (payload.content || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const tagLine = normalizedTags.length > 0 ? normalizedTags.map((t) => `#${t}`).join(' ') : '';
        const lines = [headerLine, ...contentLines, ...(tagLine ? [tagLine] : [])];
        appendToDailyNote(lines);
        return;
      }

      if (payload.mode === 'note') {
        const title = payload.title?.trim() || '웹 클립';
        const bodyText = (payload.content || '').trim();
        const mdParts: string[] = [];
        if (rawUrl) {
          mdParts.push(`> 출처: [${title || rawUrl}](${rawUrl})`);
        }
        if (bodyText) {
          mdParts.push(bodyText);
        }
        if (normalizedTags.length > 0) {
          mdParts.push(normalizedTags.map((t) => `#${t}`).join(' '));
        }
        const markdown = mdParts.join('\n\n');

        let contentJson: string;
        try {
          const headless = await getHeadless();
          const blocks = await headless.toBlocks(markdown);
          contentJson = JSON.stringify(blocks);
        } catch {
          const fallbackBlocks = markdown
            ? markdown
                .split(/\r?\n/)
                .filter((l) => l.trim())
                .map((l) => ({ type: 'paragraph', content: l }))
            : [{ type: 'paragraph', content: '' }];
          contentJson = JSON.stringify(
            fallbackBlocks.length > 0 ? fallbackBlocks : [{ type: 'paragraph', content: '' }]
          );
        }

        if (payload.updateExisting !== false && normalizedUrl) {
          const existingNote = notesRef.current.find(
            (n) =>
              !isSystemGroupNote(n) &&
              n.projectId !== TODO_PROJECT_ID &&
              (n.clipUrl === normalizedUrl || (n.content || '').includes(normalizedUrl))
          );
          if (existingNote) {
            const mergedTags = Array.from(new Set([...(existingNote.tags || []), ...normalizedTags]));
            const updatedNote: Note = {
              ...existingNote,
              title,
              content: contentJson,
              tags: mergedTags,
              clipUrl: normalizedUrl,
              updatedAt: Date.now(),
            };
            setNotes((prev) => prev.map((n) => (n.id === existingNote.id ? updatedNote : n)));
            queueNoteSync(updatedNote);
            broadcastNoteUpsert(updatedNote);
            return;
          }
        }

        const explicitProject = payload.projectId
          ? projectsRef.current.find((p) => p.id === payload.projectId)
          : undefined;
        const resourcesProject = projectsRef.current.find((p) =>
          /03_Resources|Resources|자료|리소스/i.test(p.name)
        );
        const targetProjectId = explicitProject?.id || resourcesProject?.id || DEFAULT_PROJECT_ID;

        const newNote = createEmptyNote({
          title,
          projectId: targetProjectId,
          content: contentJson,
          tags: normalizedTags,
          ...(normalizedUrl ? { clipUrl: normalizedUrl } : {}),
        });
        setNotes((prev) => [newNote, ...prev]);
        queueNoteSync(newNote);
        broadcastNoteUpsert(newNote);
      }
    });

    return unsubscribe;
  }, [isPopoutWindow, createPlannerTask, appendToDailyNote, queueNoteSync, broadcastNoteUpsert]);

  const hasEncryptedNotes = useMemo(() => hasAnyEncryptedNotes(notes), [notes]);

  const decryptAllLegacyNotes = useCallback(
    async (password: string): Promise<{ success: boolean; count: number }> => {
      const res = await recoverEncryptedNotes(notesRef.current, password);
      if (!res.success) {
        return { success: false, count: 0 };
      }

      // 복호화된 본문 중 마크다운/일반 텍스트가 있으면 BlockNote JSON으로 안전하게 변환
      const headless = await getHeadless();
      const normalized = await Promise.all(
        res.notes.map(async (n) => {
          if (!isBlocksJson(n.content) && !hasLegacyEncryptedText(n.content)) {
            const blocks = await headless.toBlocks(n.content);
            const contentJson = JSON.stringify(blocks);
            return { ...n, content: contentJson, tags: extractHashtags(n.title, contentJson) };
          }
          return n;
        }),
      );

      setNotes(normalized);
      NoteRepository.save(normalized);
      if (GoogleDriveService.isConnected()) {
        void syncWithGoogleDriveRef.current(false);
      }
      return { success: true, count: res.recoveredCount };
    },
    [],
  );

  const selected = useMemo(() => notes.find((n) => n.id === selectedId) ?? null, [notes, selectedId]);

  useEffect(() => {
    if (!selected || !selectedId || isApplyingSupabaseRemoteRef.current) return;
    const ts = Math.max(Date.now(), selected.updatedAt);
    setSeenState((prev) => {
      const prevSeenAt = prev.seenIds[selected.id];
      if (prevSeenAt !== undefined && prevSeenAt >= selected.updatedAt && !isNoteNew(selected, prev)) {
        return prev;
      }
      const next = markNoteSeen(prev, selected.id, ts);
      saveSeenState(next);
      return next;
    });
  }, [selectedId, selected?.updatedAt, selected]);

  const value = useMemo(
    () => ({
      projects,
      selectedProjectId,
      selectedProject,
      notes,
      ready,
      selectedId,
      selected,
      search,
      searchTokens,
      searchScope,
      setSearchScope,
      quickFilter,
      setQuickFilter,
      quickSearchModalOpened,
      openQuickSearchModal,
      closeQuickSearchModal,
      activeTag,
      selectedDate,
      setSelectedDate,
      openOrCreateDailyNote,
      ensureDailyNote,
      saveDailyBriefing,
      appendToDailyNote,
      showFavoriteOnly,
      tagCounts,
      tree,
      flat,
      isFiltering,
      vaultMode,
      vaultPath,
      vaultError,
      storageError,
      externalChange,
      acceptExternalChange,
      dismissExternalChange,
      activeAlarmNote,
      googleConnected,
      googleConfig,
      guestMode,
      isAuthenticated,
      primarySyncEngine,
      supabaseUser,
      supabaseConfigured,
      isSupabaseSyncing,
      supabaseSyncError,
      lastSupabaseSyncedAt,
      supabaseAccountModalOpened,
      openSupabaseAccountModal,
      closeSupabaseAccountModal,
      saveSupabaseConfig,
      loginSupabaseEmail,
      signUpSupabaseEmail,
      resendSupabaseConfirmation,
      loginSupabaseMagicLink,
      loginSupabaseGoogle,
      logoutSupabase,
      syncSupabaseNow,
      enterGuestMode,
      startLocal,
      isSyncing,
      syncError,
      lastSyncedAt: googleConfig.lastSyncedAt,
      projectSortOption,
      noteSortOption,
      sortedProjects,
      projectTree,
      hasEncryptedNotes,
      decryptAllLegacyNotes,
      setProjectSortOption,
      setNoteSortOption,
      select,
      create,
      duplicate,
      remove,
      updateTitle,
      updateContent,
      updateColor,
      setReminder,
      dismissReminder,
      snoozeReminder,
      closeAlarmModal,
      togglePin,
      toggleFavorite,
      addComment,
      updateComment,
      deleteComment,
      toggleCommentResolved,
      setParent,
      indent,
      outdent,
      restoreHistory,
      setSearch,
      setActiveTag,
      setShowFavoriteOnly,
      exportAll,
      importFromFile,
      chooseVault,
      resync,
      selectProject,
      createProject,
      updateProject,
      setProjectParent,
      indentProject,
      outdentProject,
      deleteProject,
      moveNoteToProject,
      saveGoogleConfig,
      syncWithGoogleDrive,
      syncGoogleTasks,
      isTasksSyncing,
      tasksSyncError,
      loginGoogle,
      importMobileSyncCode,
      logoutGoogle,
      googleSyncModalOpened,
      openGoogleSyncModal,
      closeGoogleSyncModal,
      addAttachment,
      removeAttachment,
      geminiModalOpened,
      geminiModalTab,
      openGeminiModal,
      closeGeminiModal,
      createNoteFromGemini,
      createQuickNote,
      createNoteFromClipboard,
      createTodosFromChecklist,
      changeTodoStatus,
      plannerViewActive,
      workspaceView,
      todoViewMode,
      todoStatusLabels,
      customTodoStatuses,
      todoStatusOrder,
      quickCaptureOpened,
      quickCaptureInitialText,
      openToday,
      openTodos,
      setTodoViewMode,
      renameTodoStatus,
      resetTodoStatusLabels,
      addCustomTodoStatus,
      deleteCustomTodoStatus,
      openNote,
      openNoteInNewWindow,
      openQuickCapture,
      closeQuickCapture,
      markNoteAsRead,
      markTaskAsRead,
      markAllAsRead,
      setNewOnlyFilter,
      toggleNewOnlyFilter,
      markNoteAsSeen,
      markAllNewAsSeen,
      customHolidays,
      unreadNoteIds,
      unreadTaskIds,
      unreadNoteCount,
      unreadTaskCount,
      totalUnreadCount,
      newNoteIds,
      newNotesCount,
      newOnlyFilter,
      openPlannerView,
      closePlannerView,
      updateTaskSchedule,
      createPlannerTask,
      addCustomHoliday,
      removeCustomHoliday,
    }),
    [
      projects,
      selectedProjectId,
      selectedProject,
      notes,
      ready,
      selectedId,
      selected,
      search,
      searchTokens,
      searchScope,
      setSearchScope,
      quickFilter,
      setQuickFilter,
      quickSearchModalOpened,
      openQuickSearchModal,
      closeQuickSearchModal,
      activeTag,
      showFavoriteOnly,
      tagCounts,
      tree,
      flat,
      isFiltering,
      vaultMode,
      vaultPath,
      vaultError,
      storageError,
      externalChange,
      acceptExternalChange,
      dismissExternalChange,
      activeAlarmNote,
      googleConnected,
      googleConfig,
      guestMode,
      isAuthenticated,
      primarySyncEngine,
      supabaseUser,
      supabaseConfigured,
      isSupabaseSyncing,
      supabaseSyncError,
      lastSupabaseSyncedAt,
      supabaseAccountModalOpened,
      openSupabaseAccountModal,
      closeSupabaseAccountModal,
      saveSupabaseConfig,
      loginSupabaseEmail,
      signUpSupabaseEmail,
      resendSupabaseConfirmation,
      loginSupabaseMagicLink,
      loginSupabaseGoogle,
      logoutSupabase,
      syncSupabaseNow,
      enterGuestMode,
      startLocal,
      isSyncing,
      syncError,
      select,
      create,
      duplicate,
      remove,
      updateTitle,
      updateContent,
      updateColor,
      setReminder,
      dismissReminder,
      snoozeReminder,
      closeAlarmModal,
      togglePin,
      toggleFavorite,
      addComment,
      updateComment,
      deleteComment,
      toggleCommentResolved,
      setParent,
      indent,
      outdent,
      restoreHistory,
      exportAll,
      importFromFile,
      chooseVault,
      resync,
      selectProject,
      createProject,
      updateProject,
      setProjectParent,
      indentProject,
      outdentProject,
      deleteProject,
      moveNoteToProject,
      saveGoogleConfig,
      syncWithGoogleDrive,
      syncGoogleTasks,
      isTasksSyncing,
      tasksSyncError,
      loginGoogle,
      importMobileSyncCode,
      logoutGoogle,
      projectSortOption,
      noteSortOption,
      sortedProjects,
      projectTree,
      hasEncryptedNotes,
      decryptAllLegacyNotes,
      setProjectSortOption,
      setNoteSortOption,
      googleSyncModalOpened,
      openGoogleSyncModal,
      closeGoogleSyncModal,
      addAttachment,
      removeAttachment,
      selectedDate,
      openOrCreateDailyNote,
      ensureDailyNote,
      saveDailyBriefing,
      appendToDailyNote,
      geminiModalOpened,
      geminiModalTab,
      openGeminiModal,
      closeGeminiModal,
      createNoteFromGemini,
      createQuickNote,
      createNoteFromClipboard,
      createTodosFromChecklist,
      changeTodoStatus,
      plannerViewActive,
      workspaceView,
      todoViewMode,
      todoStatusLabels,
      customTodoStatuses,
      todoStatusOrder,
      quickCaptureOpened,
      quickCaptureInitialText,
      openToday,
      openTodos,
      setTodoViewMode,
      renameTodoStatus,
      resetTodoStatusLabels,
      addCustomTodoStatus,
      deleteCustomTodoStatus,
      openNote,
      openNoteInNewWindow,
      openQuickCapture,
      closeQuickCapture,
      markNoteAsRead,
      markTaskAsRead,
      markAllAsRead,
      setNewOnlyFilter,
      toggleNewOnlyFilter,
      markNoteAsSeen,
      markAllNewAsSeen,
      customHolidays,
      unreadNoteIds,
      unreadTaskIds,
      unreadNoteCount,
      unreadTaskCount,
      totalUnreadCount,
      newNoteIds,
      newNotesCount,
      newOnlyFilter,
      openPlannerView,
      closePlannerView,
      updateTaskSchedule,
      createPlannerTask,
      addCustomHoliday,
      removeCustomHoliday,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNotes(): NotesState & NotesActions {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('NotesProvider 외부에서 useNotes 호출');
  return ctx;
}
