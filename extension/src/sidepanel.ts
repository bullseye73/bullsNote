import { extractKeywordTags, summarizeExtractedPage } from './aiHelper';
import {
  detectPageType,
  ExtractedPageData,
  extractPageInTab,
  finalizeExtractedPageData,
  PageType,
  RawExtractedPageData,
} from './pageExtractor';
import {
  ClipMode,
  ClipPayload,
  checkHealth,
  flushPendingClips,
  getRecentClips,
  parseTagsInput,
  queueClip,
  sendClip,
} from './clipperClient';
import {
  ClipperDraft,
  ClipperStatus,
  DEFAULT_AI_SUMMARY_INSTRUCTIONS,
  getSuccessSaveMessage,
  getTargetLocationBadge,
  loadAiInstructions,
  loadDraft,
  loadStatus,
  onClipperStorageChange,
  saveAiInstructions,
  saveDraft,
  setStatus,
} from './clipperState';

const statusBadge = document.getElementById('statusBadge') as HTMLDivElement;
const statusText = document.getElementById('statusText') as HTMLSpanElement;
const versionBadge = document.getElementById('versionBadge') as HTMLSpanElement;
const extVersionValue = document.getElementById('extVersionValue') as HTMLSpanElement;
const appVersionValue = document.getElementById('appVersionValue') as HTMLSpanElement;
const aiInstructionsInput = document.getElementById('aiInstructionsInput') as HTMLTextAreaElement;
const saveInstructionsBtn = document.getElementById('saveInstructionsBtn') as HTMLButtonElement;
const resetInstructionsBtn = document.getElementById('resetInstructionsBtn') as HTMLButtonElement;
const instructionsStatus = document.getElementById('instructionsStatus') as HTMLDivElement;
const targetLocationBadge = document.getElementById('targetLocationBadge') as HTMLSpanElement;
const updateExistingInput = document.getElementById('updateExistingInput') as HTMLInputElement;
const pageTypeSelect = document.getElementById('pageTypeSelect') as HTMLSelectElement;
const pageTypeDetected = document.getElementById('pageTypeDetected') as HTMLSpanElement;
const aiSummaryBtn = document.getElementById('aiSummaryBtn') as HTMLButtonElement;
const refreshPageBtn = document.getElementById('refreshPageBtn') as HTMLButtonElement;
const aiMeta = document.getElementById('aiMeta') as HTMLDivElement;
const titleInput = document.getElementById('titleInput') as HTMLInputElement;
const urlInput = document.getElementById('urlInput') as HTMLInputElement;
const tagsInput = document.getElementById('tagsInput') as HTMLInputElement;
const previewInput = document.getElementById('previewInput') as HTMLTextAreaElement;
const previewModeEditBtn = document.getElementById('previewModeEditBtn') as HTMLButtonElement;
const previewModeViewBtn = document.getElementById('previewModeViewBtn') as HTMLButtonElement;
const markdownPreview = document.getElementById('markdownPreview') as HTMLDivElement;
const savePrimaryBtn = document.getElementById('savePrimaryBtn') as HTMLButtonElement;
const statusBanner = document.getElementById('statusBanner') as HTMLDivElement;
const recentList = document.getElementById('recentList') as HTMLDivElement;
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));

let currentMode: ClipMode = 'note';
let previewMode: 'edit' | 'view' = 'edit';
let rawExtractedText = '';
let lastExtractedRaw: RawExtractedPageData | null = null;
let instructionsSaveTimer: number | undefined;
let instructionsStatusTimer: number | undefined;
let tabRefreshTimer: number | undefined;

function getPageTypeLabel(pageType: PageType): string {
  switch (pageType) {
    case 'shopping':
      return '🛍️ 쇼핑몰';
    case 'news':
      return '📰 뉴스';
    case 'blog':
      return '✍️ 블로그';
    default:
      return '📄 일반';
  }
}

function getSelectedPageTypeOverride(): PageType | undefined {
  const val = pageTypeSelect?.value;
  if (val === 'shopping' || val === 'news' || val === 'blog' || val === 'general') {
    return val;
  }
  return undefined;
}

function updateDetectedTypeUi(detected: PageType): void {
  if (pageTypeDetected) {
    pageTypeDetected.textContent = `감지: ${getPageTypeLabel(detected)}`;
  }
}

function showInstructionsFeedback(message: string): void {
  if (!instructionsStatus) return;
  instructionsStatus.textContent = message;
  if (instructionsStatusTimer !== undefined) {
    window.clearTimeout(instructionsStatusTimer);
  }
  instructionsStatusTimer = window.setTimeout(() => {
    instructionsStatus.textContent = '';
  }, 3000);
}

async function persistAiInstructions(rawValue: string, feedbackMessage = '✓ AI 요약 지침이 저장되었습니다.'): Promise<string> {
  const saved = await saveAiInstructions(rawValue);
  if (aiInstructionsInput && aiInstructionsInput.value !== saved && document.activeElement !== aiInstructionsInput) {
    aiInstructionsInput.value = saved;
  }
  showInstructionsFeedback(feedbackMessage);
  return saved;
}

async function initializeAiInstructions(): Promise<void> {
  const instructions = await loadAiInstructions();
  if (aiInstructionsInput) {
    aiInstructionsInput.value = instructions;
  }
}

function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/');
}

function appendInlineMarkdown(parent: HTMLElement, text: string): void {
  const tokenRe = /(\*\*[^*\n]+?\*\*|`[^`\n]+?`|\[[^\]\n]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]\n]+)\]\(([^)\s]+)\)$/);
      if (linkMatch && isSafeHttpUrl(linkMatch[2])) {
        const a = document.createElement('a');
        a.textContent = linkMatch[1];
        a.href = linkMatch[2];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function renderMarkdownToElement(container: HTMLElement, markdown: string): void {
  container.replaceChildren();
  const trimmed = (markdown || '').trim();
  if (!trimmed) {
    const empty = document.createElement('div');
    empty.className = 'markdown-preview-empty';
    empty.textContent = '미리볼 내용이 없습니다.';
    container.appendChild(empty);
    return;
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  let currentList: HTMLUListElement | null = null;

  const flushList = () => {
    if (currentList) {
      container.appendChild(currentList);
      currentList = null;
    }
  };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1].length;
      const tag = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
      const heading = document.createElement(tag);
      appendInlineMarkdown(heading, headingMatch[2].trim());
      container.appendChild(heading);
      continue;
    }

    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      if (!currentList) {
        currentList = document.createElement('ul');
      }
      const li = document.createElement('li');
      appendInlineMarkdown(li, listMatch[1].trim());
      currentList.appendChild(li);
      continue;
    }

    if (!line.trim()) {
      flushList();
      continue;
    }

    flushList();
    const p = document.createElement('p');
    appendInlineMarkdown(p, line);
    container.appendChild(p);
  }

  flushList();
}

function setPreviewMode(mode: 'edit' | 'view'): void {
  previewMode = mode;
  const isView = mode === 'view';
  previewModeEditBtn.classList.toggle('active', !isView);
  previewModeViewBtn.classList.toggle('active', isView);
  previewInput.hidden = isView;
  markdownPreview.hidden = !isView;
  if (isView) {
    renderMarkdownToElement(markdownPreview, previewInput.value);
  }
}

function formatTagsString(tags: string[]): string {
  return tags
    .map((t) => t.trim().replace(/^#+/, ''))
    .filter(Boolean)
    .map((t) => `#${t}`)
    .join(' ');
}

function applyModeUi(mode: ClipMode): void {
  currentMode = mode;
  for (const b of tabButtons) {
    b.classList.toggle('active', b.dataset.mode === mode);
  }
  targetLocationBadge.textContent = getTargetLocationBadge(mode);
}

function applyDraftToUi(draft: ClipperDraft, fromRemote = false): void {
  applyModeUi(draft.mode);
  if (!fromRemote || document.activeElement !== titleInput) {
    if (titleInput.value !== draft.title) titleInput.value = draft.title;
  }
  if (!fromRemote || document.activeElement !== urlInput) {
    if (urlInput.value !== draft.url) urlInput.value = draft.url;
  }
  if (!fromRemote || document.activeElement !== tagsInput) {
    if (tagsInput.value !== draft.tags) tagsInput.value = draft.tags;
  }
  if (!fromRemote || document.activeElement !== previewInput) {
    if (previewInput.value !== draft.content) {
      previewInput.value = draft.content;
      if (previewMode === 'view') {
        renderMarkdownToElement(markdownPreview, previewInput.value);
      }
    }
  }
  updateExistingInput.checked = draft.updateExisting !== false;
}

function applyStatusToUi(status: ClipperStatus): void {
  if (!status.message || status.kind === 'idle') {
    statusBanner.className = 'status-banner';
    statusBanner.textContent = '';
    return;
  }
  statusBanner.textContent = status.message;
  statusBanner.className = `status-banner visible ${status.kind}`;
}

async function refreshHealth(): Promise<void> {
  const health = await checkHealth();
  if (health.ok) {
    statusBadge.classList.add('online');
    statusText.textContent = `● BullsNote 실행 중${health.version ? ` v${health.version}` : ''}`;
    if (appVersionValue) {
      appVersionValue.textContent = health.version ? `v${health.version}` : '연결됨';
    }
  } else {
    statusBadge.classList.remove('online');
    statusText.textContent = '○ 앱 미실행 (로컬 큐 저장)';
    if (appVersionValue) {
      appVersionValue.textContent = '미연결';
    }
  }
}

async function renderRecentClips(): Promise<void> {
  const recent = await getRecentClips();
  recentList.replaceChildren();

  if (recent.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ai-meta';
    empty.textContent = '아직 저장한 클립이 없습니다.';
    recentList.appendChild(empty);
    return;
  }

  for (const item of recent.slice(0, 8)) {
    const card = document.createElement('div');
    card.className = 'recent-item';

    const titleEl = document.createElement('div');
    titleEl.className = 'recent-item-title';
    titleEl.textContent = item.title || item.url || '제목 없음';

    const metaEl = document.createElement('div');
    metaEl.className = 'recent-item-meta';
    const modeLabel = item.mode === 'todo' ? '할일' : item.mode === 'daily' ? '오늘 메모' : '노트';
    metaEl.textContent = `${modeLabel} · ${new Date(item.savedAt).toLocaleString('ko-KR')}`;

    card.appendChild(titleEl);
    card.appendChild(metaEl);

    card.addEventListener('click', () => {
      const nextTags = (item.tags || []).map((t) => `#${t}`).join(' ');
      const nextMode: ClipMode = item.mode === 'todo' || item.mode === 'daily' ? item.mode : 'note';
      titleInput.value = item.title || '';
      urlInput.value = item.url || '';
      tagsInput.value = nextTags;
      previewInput.value = item.content || '';
      if (previewMode === 'view') {
        renderMarkdownToElement(markdownPreview, previewInput.value);
      }
      applyModeUi(nextMode);
      void saveDraft({
        mode: nextMode,
        title: titleInput.value,
        url: urlInput.value,
        tags: nextTags,
        content: previewInput.value,
      });
    });

    recentList.appendChild(card);
  }
}

async function extractActiveTabContent(): Promise<ExtractedPageData | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;

  let nextTitle = tab.title || '';
  let nextUrl = tab.url || '';

  if (tab.id && tab.id >= 0) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPageInTab,
    });
    if (result) {
      const raw: RawExtractedPageData = {
        ...result,
        title: result.title || nextTitle,
        url: result.url || nextUrl,
      };
      lastExtractedRaw = raw;
      const detected = detectPageType({
        url: raw.url,
        ogType: raw.ogType,
        hasProductSchema: raw.hasProductSchema,
        hasArticleSchema: raw.hasArticleSchema,
        textSample: raw.text,
      });
      updateDetectedTypeUi(detected);
      return finalizeExtractedPageData(raw, getSelectedPageTypeOverride());
    }
  }

  const detected = detectPageType({ url: nextUrl });
  updateDetectedTypeUi(detected);
  return {
    title: nextTitle,
    url: nextUrl,
    pageType: getSelectedPageTypeOverride() ?? detected,
    text: '',
    headings: [],
    products: [],
  };
}

async function extractCurrentPage(forceOverwrite = true): Promise<void> {
  if (forceOverwrite) {
    if (refreshPageBtn) refreshPageBtn.disabled = true;
    applyStatusToUi(await setStatus({ kind: 'saving', message: '페이지 본문을 추출하는 중...' }));
  }
  try {
    const extracted = await extractActiveTabContent();
    if (!extracted) {
      if (forceOverwrite) {
        applyStatusToUi(await setStatus({ kind: 'error', message: '활성 탭을 찾을 수 없습니다.' }));
      }
      return;
    }

    rawExtractedText = extracted.text;
    const currentDraft = await loadDraft();
    const isNewPage = Boolean(extracted.url && extracted.url !== currentDraft.url);
    const shouldOverwriteAll = forceOverwrite || isNewPage || !currentDraft.tags.trim();
    const nextTags = shouldOverwriteAll
      ? formatTagsString(extractKeywordTags(extracted.title, extracted.text, 5, extracted.keywords))
      : currentDraft.tags;

    titleInput.value = extracted.title;
    urlInput.value = extracted.url;
    previewInput.value = extracted.text;
    if (shouldOverwriteAll) {
      tagsInput.value = nextTags;
    }
    if (previewMode === 'view') {
      renderMarkdownToElement(markdownPreview, previewInput.value);
    }

    await saveDraft({
      title: extracted.title,
      url: extracted.url,
      content: extracted.text,
      ...(shouldOverwriteAll ? { tags: nextTags } : {}),
    });
    if (forceOverwrite) {
      applyStatusToUi(await setStatus({ kind: 'success', message: '✓ 페이지 본문을 불러왔습니다.' }));
    }
  } catch {
    if (forceOverwrite) {
      applyStatusToUi(await setStatus({ kind: 'error', message: '이 페이지에서는 본문을 직접 추출할 수 없습니다.' }));
    }
  } finally {
    if (forceOverwrite && refreshPageBtn) {
      refreshPageBtn.disabled = false;
    }
  }
}

async function initializeFromDraft(): Promise<void> {
  const [draft, status] = await Promise.all([loadDraft(), loadStatus()]);
  applyDraftToUi(draft, false);
  applyStatusToUi(status);

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabUrl = tab?.url || '';
    const sameTabAsDraft = Boolean(draft.url && tabUrl && draft.url === tabUrl);
    const hasDraftContent = Boolean(draft.title || draft.content);
    if (sameTabAsDraft && hasDraftContent) {
      rawExtractedText = draft.content;
      return;
    }
  } catch {
    // fallthrough
  }
  await extractCurrentPage(false);
}

async function runAiPageSummary(): Promise<void> {
  aiSummaryBtn.disabled = true;
  aiMeta.textContent = '페이지 추출 및 AI 요약 중...';

  try {
    let extractedData: ExtractedPageData | null = null;

    try {
      const extracted = await extractActiveTabContent();
      if (extracted) {
        extractedData = extracted;
        if (extracted.text) {
          rawExtractedText = extracted.text;
        }
      }
    } catch {
      // chrome:// 등 스크립트 주입 불가 페이지면 기존 입력/추출 본문 사용
    }

    if (!extractedData) {
      const targetTitle = titleInput.value.trim();
      const targetUrl = urlInput.value.trim();
      const targetText = rawExtractedText || previewInput.value.trim();
      if (lastExtractedRaw && lastExtractedRaw.url === targetUrl) {
        extractedData = finalizeExtractedPageData(lastExtractedRaw, getSelectedPageTypeOverride());
      } else {
        const detected = detectPageType({ url: targetUrl, textSample: targetText });
        updateDetectedTypeUi(detected);
        extractedData = {
          title: targetTitle,
          url: targetUrl,
          pageType: getSelectedPageTypeOverride() ?? detected,
          text: targetText,
          headings: [],
          products: [],
        };
      }
    }

    if (!extractedData.title && !extractedData.text && extractedData.products.length === 0) {
      aiMeta.textContent = '';
      applyStatusToUi(
        await setStatus({ kind: 'error', message: '이 페이지에서 요약할 본문을 추출할 수 없습니다.' }),
      );
      return;
    }

    const instructions = aiInstructionsInput?.value.trim() || (await loadAiInstructions());
    const result = await summarizeExtractedPage(extractedData, instructions);
    const nextTags = formatTagsString(result.tags);

    titleInput.value = extractedData.title;
    urlInput.value = extractedData.url;
    tagsInput.value = nextTags;
    previewInput.value = result.markdown;
    if (previewMode === 'view') {
      renderMarkdownToElement(markdownPreview, result.markdown);
    }

    await saveDraft({
      title: extractedData.title,
      url: extractedData.url,
      tags: nextTags,
      content: result.markdown,
    });

    const typeLabel = getPageTypeLabel(result.pageType);
    aiMeta.textContent =
      result.engine === 'chrome-ai'
        ? `${typeLabel} · 엔진: Chrome Built-in AI`
        : `${typeLabel} · 엔진: 로컬 마크다운 요약 · 정제 키워드 태그`;
  } finally {
    aiSummaryBtn.disabled = false;
  }
}

async function saveCurrentClip(): Promise<void> {
  savePrimaryBtn.disabled = true;
  applyStatusToUi(await setStatus({ kind: 'saving', message: '저장 중...' }));

  try {
    const title = titleInput.value.trim() || '웹 클립';
    const url = urlInput.value.trim();
    const content = previewInput.value.trim();
    const tags = parseTagsInput(tagsInput.value);
    const updateExisting = updateExistingInput.checked;

    const payload: ClipPayload = {
      mode: currentMode,
      title,
      url,
      content,
      tags,
      updateExisting,
      ...(currentMode === 'todo' ? { quickCaptureText: title || content || '웹 할일' } : {}),
    };

    const res = await sendClip(payload);
    if (res.ok && res.delivered !== false) {
      applyStatusToUi(
        await setStatus({
          kind: 'success',
          message: getSuccessSaveMessage(currentMode, res.delivered),
        }),
      );
      await flushPendingClips();
    } else {
      const count = await queueClip(payload);
      const reason = res.error ? ` (${res.error})` : '';
      applyStatusToUi(
        await setStatus({
          kind: 'queued',
          message: `⏳ 대기열에 저장됨 (${count}건)${reason}`,
        }),
      );
      void chrome.runtime.sendMessage({ type: 'clipper:updateBadge' }).catch(() => {});
    }
  } catch (err) {
    applyStatusToUi(
      await setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : '저장 중 오류가 발생했습니다.',
      }),
    );
  } finally {
    await Promise.all([refreshHealth(), renderRecentClips()]);
    savePrimaryBtn.disabled = false;
  }
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode as ClipMode | undefined;
    if (!mode) return;
    applyModeUi(mode);
    void saveDraft({ mode });
  });
}

titleInput.addEventListener('input', () => {
  void saveDraft({ title: titleInput.value });
});

urlInput.addEventListener('input', () => {
  void saveDraft({ url: urlInput.value });
});

tagsInput.addEventListener('input', () => {
  void saveDraft({ tags: tagsInput.value });
});

previewInput.addEventListener('input', () => {
  void saveDraft({ content: previewInput.value });
});

updateExistingInput.addEventListener('change', () => {
  void saveDraft({ updateExisting: updateExistingInput.checked });
});

previewModeEditBtn.addEventListener('click', () => setPreviewMode('edit'));
previewModeViewBtn.addEventListener('click', () => setPreviewMode('view'));
aiSummaryBtn.addEventListener('click', () => void runAiPageSummary());
refreshPageBtn?.addEventListener('click', () => {
  aiMeta.textContent = '';
  void extractCurrentPage(true);
});
savePrimaryBtn.addEventListener('click', () => void saveCurrentClip());

function scheduleTabRefresh(): void {
  if (tabRefreshTimer !== undefined) {
    window.clearTimeout(tabRefreshTimer);
  }
  tabRefreshTimer = window.setTimeout(() => {
    tabRefreshTimer = undefined;
    aiMeta.textContent = '';
    void extractCurrentPage(false);
  }, 250);
}

chrome.tabs?.onActivated?.addListener(() => {
  scheduleTabRefresh();
});

chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === 'complete' || changeInfo.url)) {
    scheduleTabRefresh();
  }
});

aiInstructionsInput?.addEventListener('input', () => {
  if (instructionsSaveTimer !== undefined) {
    window.clearTimeout(instructionsSaveTimer);
  }
  instructionsSaveTimer = window.setTimeout(() => {
    void persistAiInstructions(aiInstructionsInput.value);
  }, 500);
});

aiInstructionsInput?.addEventListener('blur', () => {
  if (instructionsSaveTimer !== undefined) {
    window.clearTimeout(instructionsSaveTimer);
    instructionsSaveTimer = undefined;
  }
  void persistAiInstructions(aiInstructionsInput.value);
});

saveInstructionsBtn?.addEventListener('click', () => {
  if (instructionsSaveTimer !== undefined) {
    window.clearTimeout(instructionsSaveTimer);
    instructionsSaveTimer = undefined;
  }
  void (async () => {
    const saved = await persistAiInstructions(aiInstructionsInput.value);
    aiInstructionsInput.value = saved;
  })();
});

resetInstructionsBtn?.addEventListener('click', () => {
  if (instructionsSaveTimer !== undefined) {
    window.clearTimeout(instructionsSaveTimer);
    instructionsSaveTimer = undefined;
  }
  void (async () => {
    const saved = await saveAiInstructions(DEFAULT_AI_SUMMARY_INSTRUCTIONS);
    aiInstructionsInput.value = saved;
    showInstructionsFeedback('✓ 기본 AI 요약 지침으로 복원되었습니다.');
  })();
});

onClipperStorageChange((changes) => {
  if (changes.draft) {
    applyDraftToUi(changes.draft, true);
  }
  if (changes.status) {
    applyStatusToUi(changes.status);
  }
  if (changes.aiInstructions !== undefined && aiInstructionsInput && document.activeElement !== aiInstructionsInput) {
    if (aiInstructionsInput.value !== changes.aiInstructions) {
      aiInstructionsInput.value = changes.aiInstructions;
    }
  }
});

const extensionVersion = chrome.runtime?.getManifest?.().version ?? '0.3.0';
if (versionBadge) {
  versionBadge.textContent = `v${extensionVersion}`;
}
if (extVersionValue) {
  extVersionValue.textContent = `v${extensionVersion}`;
}

void Promise.all([refreshHealth(), initializeFromDraft(), initializeAiInstructions(), renderRecentClips()]);
