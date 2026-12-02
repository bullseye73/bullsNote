// 앱 자동 업데이트 모듈 (electron-updater 기반 + 미서명 macOS .dmg 폴백 지원)
const path = require('path');
const { execFile } = require('child_process');

const DEFAULT_OWNER = 'bullseye73';
const DEFAULT_REPO = 'bullsNote';
const INITIAL_CHECK_DELAY_MS = 5000;

/**
 * macOS .app 번들 경로 추출 (예: /Applications/BullsNote.app/Contents/MacOS/BullsNote -> /Applications/BullsNote.app)
 */
function extractMacAppBundlePath(execPath) {
  if (typeof execPath !== 'string' || !execPath) return null;
  const idx = execPath.indexOf('.app/');
  if (idx !== -1) {
    return execPath.slice(0, idx + 4);
  }
  if (execPath.endsWith('.app')) return execPath;
  return null;
}

/**
 * codesign 출력 문자열을 바탕으로 미서명(또는 ad-hoc 서명) 여부 판별
 */
function isMacCodesignUnsigned(output, exitCode) {
  const text = String(output || '');
  if (/code object is not signed at all/i.test(text)) return true;
  if (/Signature=adhoc/i.test(text)) return true;
  if (exitCode !== 0 && !/Authority=/i.test(text)) return true;
  return false;
}

/**
 * 현재 macOS 앱 번들이 미서명 빌드인지 비동기 확인
 */
function detectUnsignedMacBuild(execPath = process.execPath, platform = process.platform) {
  if (platform !== 'darwin') return Promise.resolve(false);
  const bundlePath = extractMacAppBundlePath(execPath);
  if (!bundlePath) return Promise.resolve(true);

  return new Promise((resolve) => {
    execFile('codesign', ['-dv', '--verbose=2', bundlePath], { timeout: 3000 }, (err, stdout, stderr) => {
      const combined = `${stdout || ''}\n${stderr || ''}\n${err?.message || ''}`;
      const code = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
      resolve(isMacCodesignUnsigned(combined, code));
    });
  });
}

/**
 * GitHub Releases 페이지 및 macOS .dmg 다운로드 URL 생성
 */
function buildReleaseUrls(version, info, publishConfig = {}) {
  const owner = publishConfig?.owner || DEFAULT_OWNER;
  const repo = publishConfig?.repo || DEFAULT_REPO;
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  const baseUrl = `https://github.com/${owner}/${repo}`;
  const releaseUrl = cleanVer
    ? `${baseUrl}/releases/tag/v${cleanVer}`
    : `${baseUrl}/releases/latest`;

  let downloadUrl = releaseUrl;
  const files = Array.isArray(info?.files) ? info.files : [];
  const dmgEntry = files.find((f) => {
    const name = typeof f === 'string' ? f : f?.url;
    return typeof name === 'string' && /\.dmg$/i.test(name);
  });

  if (dmgEntry && cleanVer) {
    const rawName = typeof dmgEntry === 'string' ? dmgEntry : dmgEntry.url;
    const fileName = path.posix.basename(rawName);
    downloadUrl = `${baseUrl}/releases/download/v${cleanVer}/${encodeURIComponent(fileName)}`;
  }

  return { releaseUrl, downloadUrl };
}

/**
 * 허용된 GitHub Releases URL인지 검증
 */
function isAllowedReleaseUrl(url, publishConfig = {}) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const u = new URL(url);
    const owner = publishConfig?.owner || DEFAULT_OWNER;
    const repo = publishConfig?.repo || DEFAULT_REPO;
    return (
      u.protocol === 'https:' &&
      u.hostname === 'github.com' &&
      u.pathname.startsWith(`/${owner}/${repo}/releases`)
    );
  } catch {
    return false;
  }
}

/**
 * 테스트 및 메인 프로세스 공용 업데이터 컨트롤러 생성
 */
function createUpdaterController(deps) {
  const {
    app,
    autoUpdater,
    getMainWindow,
    shell,
    onBeforeQuitForUpdate,
    packageJson = {},
    platform = process.platform,
    detectUnsignedMac = () => detectUnsignedMacBuild(process.execPath, platform),
    initialDelayMs = INITIAL_CHECK_DELAY_MS,
  } = deps;

  const publishConfig = packageJson?.build?.publish || {};
  const isPackaged = Boolean(app?.isPackaged);
  const currentVersion = packageJson?.version || app?.getVersion?.() || '';

  let state = {
    status: 'idle',
    currentVersion,
    isPackaged,
    platform,
  };

  let macUnsignedPromise = null;
  let initialTimer = null;
  let initialized = false;
  let latestAvailableInfo = null;

  function getMacUnsigned() {
    if (platform !== 'darwin') return Promise.resolve(false);
    if (!macUnsignedPromise) {
      macUnsignedPromise = Promise.resolve(detectUnsignedMac()).catch(() => true);
    }
    return macUnsignedPromise;
  }

  function emitState(nextPatch) {
    state = { ...state, ...nextPatch };
    try {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('updater:status', state);
      }
    } catch {
      /* ignore */
    }
    return state;
  }

  function toFallbackDmg(version, info, message) {
    const { releaseUrl, downloadUrl } = buildReleaseUrls(version, info || latestAvailableInfo, publishConfig);
    return emitState({
      status: 'fallback-dmg',
      version: version || latestAvailableInfo?.version || state.version,
      releaseUrl,
      downloadUrl,
      percent: undefined,
      message:
        message ||
        'macOS 미서명 빌드 환경에서는 자동 재시작 설치 대신 DMG 설치 파일을 직접 내려받아 업데이트해 주세요.',
    });
  }

  function attachAutoUpdaterEvents() {
    if (!autoUpdater || initialized) return;
    initialized = true;

    autoUpdater.on('checking-for-update', () => {
      emitState({ status: 'checking', message: undefined });
    });

    autoUpdater.on('update-available', async (info) => {
      latestAvailableInfo = info || null;
      const nextVersion = info?.version || '';
      const unsignedMac = await getMacUnsigned();
      if (unsignedMac) {
        toFallbackDmg(nextVersion, info);
        return;
      }
      emitState({
        status: 'available',
        version: nextVersion,
        releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : undefined,
        message: undefined,
      });
    });

    autoUpdater.on('update-not-available', (info) => {
      emitState({
        status: 'not-available',
        version: info?.version || currentVersion,
        percent: undefined,
        message: undefined,
      });
    });

    autoUpdater.on('download-progress', (progress) => {
      const percent = typeof progress?.percent === 'number' ? Math.round(progress.percent * 10) / 10 : 0;
      emitState({
        status: 'downloading',
        percent,
        bytesPerSecond: progress?.bytesPerSecond,
        transferred: progress?.transferred,
        total: progress?.total,
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      latestAvailableInfo = info || latestAvailableInfo;
      emitState({
        status: 'downloaded',
        version: info?.version || state.version,
        percent: 100,
        releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : undefined,
        message: undefined,
      });
    });

    autoUpdater.on('before-quit-for-update', () => {
      if (typeof onBeforeQuitForUpdate === 'function') {
        onBeforeQuitForUpdate();
      }
    });

    autoUpdater.on('error', async (err) => {
      const msg = err?.message || String(err || '업데이트 확인 중 오류가 발생했습니다.');
      const unsignedMac = await getMacUnsigned();
      // 미서명 macOS에서 자동 업데이트/서명 검증 오류 시 DMG 폴백으로 전환
      if (platform === 'darwin' && (unsignedMac || /code signature|shipit|squirrel|zip/i.test(msg))) {
        toFallbackDmg(state.version || latestAvailableInfo?.version, latestAvailableInfo, msg);
        return;
      }
      emitState({
        status: 'error',
        message: msg,
      });
    });
  }

  async function start() {
    if (!isPackaged || !autoUpdater) return state;

    const unsignedMac = await getMacUnsigned();
    autoUpdater.autoDownload = !unsignedMac;
    autoUpdater.autoInstallOnAppQuit = !unsignedMac;
    attachAutoUpdaterEvents();

    if (initialTimer) clearTimeout(initialTimer);
    initialTimer = setTimeout(() => {
      checkForUpdates().catch(() => {});
    }, initialDelayMs);
    if (typeof initialTimer.unref === 'function') {
      initialTimer.unref();
    }
    return state;
  }

  async function checkForUpdates() {
    if (!isPackaged) {
      return emitState({
        status: 'idle',
        message: '개발 모드(unpackaged)에서는 자동 업데이트 확인을 건너뜁니다.',
      });
    }
    if (!autoUpdater) {
      return emitState({
        status: 'error',
        message: 'electron-updater 모듈을 불러올 수 없습니다.',
      });
    }

    const unsignedMac = await getMacUnsigned();
    autoUpdater.autoDownload = !unsignedMac;
    autoUpdater.autoInstallOnAppQuit = !unsignedMac;
    attachAutoUpdaterEvents();

    try {
      emitState({ status: 'checking', message: undefined });
      await autoUpdater.checkForUpdates();
      return state;
    } catch (err) {
      const msg = err?.message || String(err || '업데이트 확인 실패');
      if (platform === 'darwin' && unsignedMac) {
        return toFallbackDmg(state.version || latestAvailableInfo?.version, latestAvailableInfo, msg);
      }
      return emitState({ status: 'error', message: msg });
    }
  }

  async function quitAndInstall() {
    if (!isPackaged || !autoUpdater) {
      return { success: false, fallback: false, reason: 'not-packaged' };
    }

    const unsignedMac = await getMacUnsigned();
    if (unsignedMac) {
      const fallbackState = toFallbackDmg(state.version || latestAvailableInfo?.version, latestAvailableInfo);
      if (shell && typeof shell.openExternal === 'function' && isAllowedReleaseUrl(fallbackState.downloadUrl, publishConfig)) {
        shell.openExternal(fallbackState.downloadUrl).catch(() => {});
      }
      return { success: false, fallback: true, url: fallbackState.downloadUrl };
    }

    try {
      if (typeof onBeforeQuitForUpdate === 'function') {
        onBeforeQuitForUpdate();
      }
      autoUpdater.quitAndInstall(false, true);
      return { success: true };
    } catch (err) {
      const msg = err?.message || String(err || '업데이트 설치 실패');
      if (platform === 'darwin') {
        const fallbackState = toFallbackDmg(state.version || latestAvailableInfo?.version, latestAvailableInfo, msg);
        if (shell && typeof shell.openExternal === 'function' && isAllowedReleaseUrl(fallbackState.downloadUrl, publishConfig)) {
          shell.openExternal(fallbackState.downloadUrl).catch(() => {});
        }
        return { success: false, fallback: true, url: fallbackState.downloadUrl, error: msg };
      }
      emitState({ status: 'error', message: msg });
      return { success: false, fallback: false, error: msg };
    }
  }

  async function openReleasePage(customUrl) {
    const target =
      customUrl && isAllowedReleaseUrl(customUrl, publishConfig)
        ? customUrl
        : buildReleaseUrls(state.version, latestAvailableInfo, publishConfig).releaseUrl;
    if (!isAllowedReleaseUrl(target, publishConfig)) {
      return { success: false, error: '허용되지 않은 릴리스 URL입니다.' };
    }
    if (shell && typeof shell.openExternal === 'function') {
      await shell.openExternal(target);
      return { success: true, url: target };
    }
    return { success: false, error: 'shell.openExternal을 사용할 수 없습니다.' };
  }

  function getState() {
    return state;
  }

  function dispose() {
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
  }

  return {
    start,
    checkForUpdates,
    quitAndInstall,
    openReleasePage,
    getState,
    dispose,
  };
}

/**
 * Electron 메인 프로세스에서 IPC 등록 및 자동 업데이트 시작
 */
function initUpdater({ app, getMainWindow, secureHandle, shell, onBeforeQuitForUpdate, packageJson }) {
  let autoUpdater = null;
  if (app?.isPackaged) {
    try {
      ({ autoUpdater } = require('electron-updater'));
    } catch (err) {
      console.warn('[BullsNote] electron-updater 로드 실패:', err?.message || err);
    }
  }

  const controller = createUpdaterController({
    app,
    autoUpdater,
    getMainWindow,
    shell,
    onBeforeQuitForUpdate,
    packageJson,
  });

  if (typeof secureHandle === 'function') {
    secureHandle('updater:getState', () => controller.getState());
    secureHandle('updater:checkForUpdates', () => controller.checkForUpdates());
    secureHandle('updater:quitAndInstall', () => controller.quitAndInstall());
    secureHandle('updater:openReleasePage', (_event, url) => controller.openReleasePage(url));
  }

  controller.start().catch((err) => {
    console.warn('[BullsNote] 업데이터 초기화 실패:', err?.message || err);
  });

  return controller;
}

module.exports = {
  initUpdater,
  createUpdaterController,
  extractMacAppBundlePath,
  isMacCodesignUnsigned,
  detectUnsignedMacBuild,
  buildReleaseUrls,
  isAllowedReleaseUrl,
};
