import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  extractMacAppBundlePath,
  isMacCodesignUnsigned,
  buildReleaseUrls,
  isAllowedReleaseUrl,
  createUpdaterController,
} from '../updater.js';

function createMockAutoUpdater() {
  const emitter = new EventEmitter() as EventEmitter & {
    autoDownload: boolean;
    autoInstallOnAppQuit: boolean;
    checkForUpdates: ReturnType<typeof vi.fn>;
    quitAndInstall: ReturnType<typeof vi.fn>;
  };
  emitter.autoDownload = false;
  emitter.autoInstallOnAppQuit = false;
  emitter.checkForUpdates = vi.fn().mockResolvedValue(undefined);
  emitter.quitAndInstall = vi.fn();
  return emitter;
}

function createMockWindow() {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  return {
    sent,
    win: {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          sent.push({ channel, payload });
        },
      },
    },
  };
}

describe('electron/updater helpers', () => {
  it('macOS .app 번들 경로를 올바르게 추출한다', () => {
    expect(extractMacAppBundlePath('/Applications/BullsNote.app/Contents/MacOS/BullsNote')).toBe(
      '/Applications/BullsNote.app',
    );
    expect(extractMacAppBundlePath('/Users/test/BullsNote.app')).toBe('/Users/test/BullsNote.app');
    expect(extractMacAppBundlePath('/usr/local/bin/node')).toBeNull();
  });

  it('codesign 출력에서 미서명 및 ad-hoc 서명 빌드를 판별한다', () => {
    expect(isMacCodesignUnsigned('code object is not signed at all', 1)).toBe(true);
    expect(isMacCodesignUnsigned('Executable=/Applications/BullsNote.app\nSignature=adhoc', 0)).toBe(true);
    expect(
      isMacCodesignUnsigned('Authority=Developer ID Application: BullsNote (TEAMID)', 0),
    ).toBe(false);
  });

  it('GitHub Releases 및 .dmg 다운로드 URL을 생성한다', () => {
    const withDmg = buildReleaseUrls(
      '2.1.0',
      { files: [{ url: 'BullsNote-2.1.0-arm64.dmg' }, { url: 'BullsNote-2.1.0-arm64-mac.zip' }] },
      { owner: 'bullseye73', repo: 'bullsNote' },
    );
    expect(withDmg.releaseUrl).toBe('https://github.com/bullseye73/bullsNote/releases/tag/v2.1.0');
    expect(withDmg.downloadUrl).toBe(
      'https://github.com/bullseye73/bullsNote/releases/download/v2.1.0/BullsNote-2.1.0-arm64.dmg',
    );

    const withoutDmg = buildReleaseUrls('v2.1.0', {}, { owner: 'bullseye73', repo: 'bullsNote' });
    expect(withoutDmg.downloadUrl).toBe('https://github.com/bullseye73/bullsNote/releases/tag/v2.1.0');
  });

  it('허용된 GitHub Releases URL만 검증을 통과한다', () => {
    expect(
      isAllowedReleaseUrl('https://github.com/bullseye73/bullsNote/releases/tag/v2.1.0'),
    ).toBe(true);
    expect(isAllowedReleaseUrl('https://evil.com/bullseye73/bullsNote/releases')).toBe(false);
    expect(isAllowedReleaseUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('createUpdaterController', () => {
  it('개발 모드(isPackaged=false)에서는 자동 업데이트를 실행하지 않고 안전하게 idle을 유지한다', async () => {
    const autoUpdater = createMockAutoUpdater();
    const { win } = createMockWindow();
    const ctrl = createUpdaterController({
      app: { isPackaged: false, getVersion: () => '2.0.13' },
      autoUpdater,
      getMainWindow: () => win,
      shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
      packageJson: { version: '2.0.13' },
      platform: 'win32',
    });

    await ctrl.start();
    const res = await ctrl.checkForUpdates();
    expect(res.status).toBe('idle');
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    const installRes = await ctrl.quitAndInstall();
    expect(installRes.success).toBe(false);
    expect(installRes.reason).toBe('not-packaged');
    ctrl.dispose();
  });

  it('Windows 패키징 환경에서 백그라운드 다운로드 후 quitAndInstall 시 markQuitting과 설치를 호출한다', async () => {
    const autoUpdater = createMockAutoUpdater();
    const { win, sent } = createMockWindow();
    const onBeforeQuitForUpdate = vi.fn();

    const ctrl = createUpdaterController({
      app: { isPackaged: true, getVersion: () => '2.0.13' },
      autoUpdater,
      getMainWindow: () => win,
      shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
      onBeforeQuitForUpdate,
      packageJson: { version: '2.0.13', build: { publish: { owner: 'bullseye73', repo: 'bullsNote' } } },
      platform: 'win32',
      initialDelayMs: 60_000,
    });

    await ctrl.start();
    expect(autoUpdater.autoDownload).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);

    await ctrl.checkForUpdates();
    autoUpdater.emit('update-available', { version: '2.1.0' });
    autoUpdater.emit('download-progress', { percent: 52.34, bytesPerSecond: 1024, transferred: 500, total: 1000 });
    autoUpdater.emit('update-downloaded', { version: '2.1.0' });

    const downloadedState = ctrl.getState() as { status: string; version?: string };
    expect(downloadedState.status).toBe('downloaded');
    expect(downloadedState.version).toBe('2.1.0');
    expect(sent.some((e) => e.channel === 'updater:status' && (e.payload as { status: string }).status === 'downloaded')).toBe(true);

    const installRes = await ctrl.quitAndInstall();
    expect(installRes.success).toBe(true);
    expect(onBeforeQuitForUpdate).toHaveBeenCalledTimes(1);
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
    ctrl.dispose();
  });

  it('미서명 macOS 환경에서는 update-available 시 .dmg 폴백 상태로 전환하고 autoDownload를 비활성화한다', async () => {
    const autoUpdater = createMockAutoUpdater();
    const { win } = createMockWindow();
    const openExternal = vi.fn().mockResolvedValue(undefined);

    const ctrl = createUpdaterController({
      app: { isPackaged: true, getVersion: () => '2.0.13' },
      autoUpdater,
      getMainWindow: () => win,
      shell: { openExternal },
      packageJson: { version: '2.0.13', build: { publish: { owner: 'bullseye73', repo: 'bullsNote' } } },
      platform: 'darwin',
      detectUnsignedMac: async () => true,
      initialDelayMs: 60_000,
    });

    await ctrl.start();
    expect(autoUpdater.autoDownload).toBe(false);

    autoUpdater.emit('update-available', {
      version: '2.1.0',
      files: [{ url: 'BullsNote-2.1.0-arm64.dmg' }],
    });
    // async handler 대기
    await new Promise((r) => setTimeout(r, 10));

    const fallbackState = ctrl.getState() as { status: string; downloadUrl?: string };
    expect(fallbackState.status).toBe('fallback-dmg');
    expect(fallbackState.downloadUrl).toBe(
      'https://github.com/bullseye73/bullsNote/releases/download/v2.1.0/BullsNote-2.1.0-arm64.dmg',
    );

    const installRes = await ctrl.quitAndInstall();
    expect(installRes.fallback).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(
      'https://github.com/bullseye73/bullsNote/releases/download/v2.1.0/BullsNote-2.1.0-arm64.dmg',
    );
    ctrl.dispose();
  });
});
