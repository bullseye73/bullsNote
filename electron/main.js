const { app, BrowserWindow, nativeImage, shell, Notification, Menu, MenuItem, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const packageJson = require('../package.json');
const { registerVaultIpc } = require('./vault-ipc');
const { registerGoogleAuthIpc } = require('./google-auth-ipc');
const { registerMcpIpc } = require('./mcp-ipc');
const { registerPrintIpc } = require('./print-ipc');
const { setupTray } = require('./tray');
const { isAppUrl } = require('./app-origin');
const { secureHandle } = require('./ipc-guard');
const { startClipperBridge, stopClipperBridge, getClipperInfo } = require('./clipper-bridge');
const { initUpdater } = require('./updater');

const isDev = !app.isPackaged;
app.name = 'BullsNote';
if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('com.bullsnote.app');
}

// 중복 실행 방지: 이미 실행 중인 인스턴스가 있으면 기존 창을 활성화하고 새 인스턴스는 종료
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;
const noteWindows = new Map();
let trayCtl = { tray: null, requestQuit: () => app.quit(), isQuitting: () => true };
let updaterCtl = null;

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function setupAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: 'BullsNote 정보' },
              { type: 'separator' },
              { role: 'services', label: '서비스' },
              { type: 'separator' },
              { role: 'hide', label: 'BullsNote 숨기기' },
              { role: 'hideOthers', label: '기타 숨기기' },
              { role: 'unhide', label: '모두 보기' },
              { type: 'separator' },
              { role: 'quit', label: 'BullsNote 종료' },
            ],
          },
        ]
      : []),
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소', accelerator: 'CmdOrCtrl+Z' },
        { role: 'redo', label: '다시 실행', accelerator: isMac ? 'Shift+CmdOrCtrl+Z' : 'Ctrl+Y' },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기', accelerator: 'CmdOrCtrl+X' },
        { role: 'copy', label: '복사', accelerator: 'CmdOrCtrl+C' },
        { role: 'paste', label: '붙여넣기', accelerator: 'CmdOrCtrl+V' },
        { role: 'pasteAndMatchStyle', label: '서식 없이 붙여넣기', accelerator: 'Shift+CmdOrCtrl+V' },
        { role: 'delete', label: '삭제' },
        { role: 'selectAll', label: '모두 선택', accelerator: 'CmdOrCtrl+A' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { role: 'reload', label: '새로고침', accelerator: 'CmdOrCtrl+R' },
        { role: 'forceReload', label: '강제 새로고침', accelerator: 'Shift+CmdOrCtrl+R' },
        { role: 'toggleDevTools', label: '개발자 도구', accelerator: 'F12' },
        { type: 'separator' },
        { role: 'resetZoom', label: '실제 크기', accelerator: 'CmdOrCtrl+0' },
        { role: 'zoomIn', label: '확대', accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomOut', label: '축소', accelerator: 'CmdOrCtrl+-' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면', accelerator: 'F11' },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function getPlatformIconPath() {
  const fileName =
    process.platform === 'win32'
      ? 'icon.ico'
      : 'icon.png';
  return path.join(__dirname, 'assets', fileName);
}

/** 내부 노트 링크(#note-ID, note://ID)에서 노트 ID 추출 */
function extractNoteId(url) {
  if (typeof url !== 'string') return null;
  const m = url.match(/#note-([a-zA-Z0-9_-]+)/) || url.match(/^note:\/\/([a-zA-Z0-9_-]+)/);
  return m && m[1] ? m[1] : null;
}

/** http/https 만 시스템 브라우저로 오픈 (file:, javascript:, 커스텀 스킴 등은 무시) */
function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      shell.openExternal(u.toString()).catch(() => {});
    }
  } catch {
    /* invalid url */
  }
}

// 모든 webContents(혹시 생길 수 있는 자식 창·webview 포함)에 대한 전역 방어선
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url) && !extractNoteId(url)) {
      e.preventDefault();
    }
  });
  contents.on('will-redirect', (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
});

function getSharedWindowOptions(overrides = {}) {
  const iconPath = getPlatformIconPath();
  const appVersion = packageJson.version || app.getVersion();
  const isDark = nativeTheme.shouldUseDarkColors;
  const isMac = process.platform === 'darwin';

  return {
    title: `BullsNote v${appVersion}`,
    backgroundColor: isDark ? '#121214' : '#ffffff',
    icon: nativeImage.createFromPath(iconPath),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 12 } }
      : {
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: isDark ? '#a1a1aa' : '#52525b',
            height: 40,
          },
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [`--app-version=${appVersion}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
    autoHideMenuBar: true,
    ...overrides,
  };
}

function attachContextMenu(win) {
  // 마우스 우클릭 컨텍스트 메뉴 등록 (잘라내기, 복사, 붙여넣기, 모두 선택 등)
  win.webContents.on('context-menu', (_event, params) => {
    const contextMenu = new Menu();

    const hasSelection = params.selectionText && params.selectionText.trim().length > 0;

    // 편집 가능한 영역 (BlockNote 에디터, input, textarea 등)
    if (params.isEditable) {
      contextMenu.append(new MenuItem({ role: 'undo', label: '실행 취소 (Undo)', accelerator: 'CmdOrCtrl+Z' }));
      contextMenu.append(new MenuItem({ role: 'redo', label: '다시 실행 (Redo)', accelerator: 'CmdOrCtrl+Y' }));
      contextMenu.append(new MenuItem({ type: 'separator' }));
      contextMenu.append(new MenuItem({ role: 'cut', label: '잘라내기 (Cut)', accelerator: 'CmdOrCtrl+X', enabled: hasSelection }));
      contextMenu.append(new MenuItem({ role: 'copy', label: '복사 (Copy)', accelerator: 'CmdOrCtrl+C', enabled: hasSelection }));
      contextMenu.append(new MenuItem({ role: 'paste', label: '붙여넣기 (Paste)', accelerator: 'CmdOrCtrl+V' }));
      contextMenu.append(new MenuItem({ role: 'pasteAndMatchStyle', label: '텍스트만 붙여넣기', accelerator: 'Shift+CmdOrCtrl+V' }));
      contextMenu.append(new MenuItem({ role: 'delete', label: '삭제 (Delete)' }));
      contextMenu.append(new MenuItem({ type: 'separator' }));
      contextMenu.append(new MenuItem({ role: 'selectAll', label: '모두 선택 (Select All)', accelerator: 'CmdOrCtrl+A' }));
    } else {
      if (hasSelection) {
        contextMenu.append(new MenuItem({ role: 'copy', label: '복사 (Copy)', accelerator: 'CmdOrCtrl+C' }));
        contextMenu.append(new MenuItem({ type: 'separator' }));
      }
      contextMenu.append(new MenuItem({ role: 'selectAll', label: '모두 선택 (Select All)', accelerator: 'CmdOrCtrl+A' }));
    }

    contextMenu.popup({ window: win });
  });
}

function focusMainAndOpenNote(noteId) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('alarm:openNote', noteId);
  }
}

function attachNavigationGuards(win, { isPopout = false } = {}) {
  // 외부 링크 클릭 시 새 Electron 창 대신 시스템 기본 브라우저로 오픈
  win.webContents.setWindowOpenHandler(({ url }) => {
    const noteId = extractNoteId(url);
    if (noteId) {
      if (isPopout) {
        focusMainAndOpenNote(noteId);
      } else {
        win.webContents.send('alarm:openNote', noteId);
      }
      return { action: 'deny' };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });

  // 본문 내 링크로 인한 창 이동 방지 (앱 index.html 외 모든 문서 이동 차단)
  win.webContents.on('will-navigate', (event, url) => {
    const noteId = extractNoteId(url);
    if (noteId) {
      event.preventDefault();
      if (isPopout) {
        focusMainAndOpenNote(noteId);
      } else {
        win.webContents.send('alarm:openNote', noteId);
      }
      return;
    }
    if (!isAppUrl(url)) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });
}

function closeAllNoteWindows() {
  for (const win of noteWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.close();
    }
  }
  noteWindows.clear();
}

function applyTitleBarOverlayToWindow(win, isDark, overlayColor = '#00000000') {
  if (!win || win.isDestroyed()) return;
  if (process.platform !== 'darwin' && typeof win.setTitleBarOverlay === 'function') {
    try {
      win.setTitleBarOverlay({
        color: overlayColor,
        symbolColor: isDark ? '#a1a1aa' : '#52525b',
        height: 40,
      });
    } catch {
      // ignore if unsupported on some Linux WMs
    }
  }
}

function createWindow() {
  const win = new BrowserWindow(
    getSharedWindowOptions({
      width: 1280,
      height: 820,
      minWidth: 920,
      minHeight: 600,
    }),
  );
  mainWindow = win;

  nativeTheme.on('updated', () => {
    const dark = nativeTheme.shouldUseDarkColors;
    applyTitleBarOverlayToWindow(mainWindow, dark);
    for (const nw of noteWindows.values()) {
      applyTitleBarOverlayToWindow(nw, dark);
    }
  });

  attachContextMenu(win);
  attachNavigationGuards(win, { isPopout: false });

  // 닫기 버튼 -> 종료 대신 트레이로 숨김
  win.on('close', (e) => {
    if (!trayCtl.isQuitting()) {
      e.preventDefault();
      win.hide();
    } else {
      closeAllNoteWindows();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  if (isDev) {
    win.loadURL('http://localhost:5190');
    // win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
  return win;
}

function createNoteWindow(noteId) {
  const win = new BrowserWindow(
    getSharedWindowOptions({
      width: 960,
      height: 740,
      minWidth: 520,
      minHeight: 420,
    }),
  );

  attachContextMenu(win);
  attachNavigationGuards(win, { isPopout: true });

  noteWindows.set(noteId, win);
  win.on('closed', () => {
    if (noteWindows.get(noteId) === win) {
      noteWindows.delete(noteId);
    }
  });

  const search = `popout=1&noteId=${encodeURIComponent(noteId)}`;
  if (isDev) {
    win.loadURL(`http://localhost:5190?${search}`);
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'), { search });
  }
  return win;
}

app.whenReady().then(() => {
  // macOS Dock 및 앱 정보창(About) 아이콘 명시적 적용 (개발/프로덕션 모두 지원)
  if (process.platform === 'darwin') {
    const macPngPath = path.join(__dirname, 'assets', 'icon.png');
    try {
      const dockIcon = nativeImage.createFromPath(macPngPath);
      if (app.dock && !dockIcon.isEmpty()) {
        app.dock.setIcon(dockIcon);
      }
      if (typeof app.setAboutPanelOptions === 'function') {
        app.setAboutPanelOptions({
          applicationName: 'BullsNote',
          applicationVersion: packageJson.version || app.getVersion(),
          iconPath: macPngPath,
        });
      }
    } catch (e) {
      console.warn('[BullsNote] macOS Dock 아이콘 설정 실패:', e);
    }
  }

  setupAppMenu();
  registerVaultIpc(app);
  registerGoogleAuthIpc(app);
  registerMcpIpc(app);

  secureHandle('window:setTitleBarTheme', (_event, isDark) => {
    const overlayColor = isDark ? '#121214' : '#f4f4f5';
    applyTitleBarOverlayToWindow(mainWindow, Boolean(isDark), overlayColor);
    for (const nw of noteWindows.values()) {
      applyTitleBarOverlayToWindow(nw, Boolean(isDark), overlayColor);
    }
    return true;
  });

  secureHandle('badge:setCount', (_event, count) => {
    const safeCount = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
    try {
      if (typeof app.setBadgeCount === 'function') {
        app.setBadgeCount(safeCount);
      }
      if (process.platform === 'darwin' && app.dock && typeof app.dock.setBadge === 'function') {
        app.dock.setBadge(safeCount > 0 ? String(safeCount) : '');
      }
      return true;
    } catch {
      return false;
    }
  });

  secureHandle('window:openNoteWindow', (_event, noteId) => {
    if (typeof noteId !== 'string' || !noteId.trim()) {
      return { success: false, error: '유효하지 않은 노트 ID입니다.' };
    }
    const cleanId = noteId.trim();
    const existing = noteWindows.get(cleanId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return { success: true, reused: true };
    }
    createNoteWindow(cleanId);
    return { success: true, reused: false };
  });

  secureHandle('notification:show', (event, { title, body, noteId }) => {
    if (!Notification.isSupported()) return false;
    try {
      const notif = new Notification({
        title: String(title || 'BullsNote 알람').slice(0, 200),
        body: String(body || '').slice(0, 500),
        icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
        silent: false,
      });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
          if (typeof noteId === 'string' && /^[a-zA-Z0-9_-]+$/.test(noteId)) {
            mainWindow.webContents.send('alarm:openNote', noteId);
          }
        }
      });
      notif.show();
      return true;
    } catch {
      return false;
    }
  });

  registerPrintIpc();

  secureHandle('clipper:getInfo', () => getClipperInfo());
  startClipperBridge(() => mainWindow).catch((err) => {
    console.warn('[BullsNote] Clipper bridge start failed:', err);
  });

  trayCtl = setupTray({ app }, () => mainWindow);
  createWindow();
  updaterCtl = initUpdater({
    app,
    getMainWindow: () => mainWindow,
    secureHandle,
    shell,
    onBeforeQuitForUpdate: () => {
      if (trayCtl && typeof trayCtl.markQuitting === 'function') {
        trayCtl.markQuitting();
      }
    },
    packageJson,
  });
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

// Cmd+Q 또는 app.quit() 호출 시 트레이 숨김 방지 플래그 활성화 및 독립 창 정리
app.on('before-quit', () => {
  if (trayCtl && typeof trayCtl.markQuitting === 'function') {
    trayCtl.markQuitting();
  }
  if (updaterCtl && typeof updaterCtl.dispose === 'function') {
    updaterCtl.dispose();
  }
  stopClipperBridge().catch(() => {});
  closeAllNoteWindows();
});

// 트레이 상주를 위해 창이 모두 닫혀도 종료하지 않음 (종료는 트레이 메뉴)
app.on('window-all-closed', () => {
  /* keep running in tray */
});
