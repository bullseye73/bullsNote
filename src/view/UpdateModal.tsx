// VIEW: 백그라운드 자동 업데이트 완료 재시작 팝업 및 수동 업데이트 확인 모달
import { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Progress,
  Stack,
  Text,
} from '@mantine/core';
import {
  IconAlertCircle,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconRefresh,
  IconSparkles,
} from '@tabler/icons-react';
import type { UpdaterState } from '../electron';
import { APP_VERSION } from '../model/version';

export const CHECK_UPDATE_EVENT = 'bullsnote:check-update';

export function triggerManualUpdateCheck(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CHECK_UPDATE_EVENT));
}

export function UpdateModal() {
  const updater = typeof window !== 'undefined' ? window.bullsNote?.updater : undefined;

  const [state, setState] = useState<UpdaterState | null>(null);
  const [opened, setOpened] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (!updater) return;

    let mounted = true;

    updater
      .getState()
      .then((initial) => {
        if (!mounted || !initial) return;
        setState(initial);
        if (initial.status === 'downloaded' || initial.status === 'fallback-dmg') {
          setOpened(true);
        }
      })
      .catch(() => {});

    const unsubscribe = updater.onStatus((next) => {
      if (!mounted) return;
      setState(next);
      if (next.status === 'downloaded' || next.status === 'fallback-dmg') {
        setOpened(true);
      }
    });

    const handleManualCheck = () => {
      setManualMode(true);
      setOpened(true);
      updater.checkForUpdates().then((res) => {
        if (mounted && res) setState(res);
      }).catch(() => {});
    };

    window.addEventListener(CHECK_UPDATE_EVENT, handleManualCheck);

    return () => {
      mounted = false;
      unsubscribe();
      window.removeEventListener(CHECK_UPDATE_EVENT, handleManualCheck);
    };
  }, [updater]);

  if (!updater) return null;

  const status = state?.status ?? 'idle';
  const nextVersion = state?.version ? `v${state.version.replace(/^v/i, '')}` : '';
  const currentVersion = `v${(state?.currentVersion || APP_VERSION).replace(/^v/i, '')}`;

  const handleClose = () => {
    setOpened(false);
    setManualMode(false);
  };

  const handleQuitAndInstall = async () => {
    setInstalling(true);
    try {
      const res = await updater.quitAndInstall();
      if (res?.fallback) {
        setInstalling(false);
      }
    } catch {
      setInstalling(false);
    }
  };

  const handleOpenDmg = async () => {
    await updater.openReleasePage(state?.downloadUrl || state?.releaseUrl);
    handleClose();
  };

  // 백그라운드 자동 모드에서는 downloaded / fallback-dmg 일 때만 팝업 노출
  const shouldShow =
    opened &&
    (status === 'downloaded' || status === 'fallback-dmg' || manualMode);

  const modalTitle =
    status === 'downloaded'
      ? `새 버전(${nextVersion}) 업데이트 준비 완료`
      : status === 'fallback-dmg'
      ? `새 버전(${nextVersion}) 업데이트 안내`
      : '앱 업데이트 확인';

  return (
    <Modal
      opened={shouldShow}
      onClose={handleClose}
      title={
        <Group gap="xs">
          <IconSparkles size={19} color="var(--mantine-color-blue-6)" />
          <Text fw={700} size="md">
            {modalTitle}
          </Text>
        </Group>
      }
      centered
      shadow="xl"
      radius="md"
      overlayProps={{ backgroundOpacity: 0.55, blur: 3 }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="center">
          <Text size="xs" c="dimmed">
            현재 설치된 버전
          </Text>
          <Badge size="sm" variant="light" color="gray">
            {currentVersion}
          </Badge>
        </Group>

        {status === 'downloaded' && (
          <>
            <Alert color="blue" variant="light" icon={<IconDownload size={16} />}>
              새 버전({nextVersion})이 백그라운드에서 다운로드되었습니다. 지금 재시작하면 즉시
              업데이트가 적용됩니다.
            </Alert>
            <Text size="xs" c="dimmed">
              &ldquo;나중에&rdquo;를 선택하시면 앱을 완전히 종료할 때 자동으로 설치됩니다.
            </Text>
            <Group justify="flex-end" gap="xs" mt="xs">
              <Button variant="default" onClick={handleClose} disabled={installing}>
                나중에
              </Button>
              <Button
                variant="filled"
                color="blue"
                leftSection={<IconRefresh size={15} />}
                loading={installing}
                onClick={() => void handleQuitAndInstall()}
              >
                지금 재시작하여 업데이트
              </Button>
            </Group>
          </>
        )}

        {status === 'fallback-dmg' && (
          <>
            <Alert color="blue" variant="light" icon={<IconExternalLink size={16} />}>
              새 버전({nextVersion})이 출시되었습니다. macOS 환경에서는 DMG 설치 파일을 내려받아
              응용 프로그램 폴더에 덮어쓰기 설치해 주세요.
            </Alert>
            <Group justify="flex-end" gap="xs" mt="xs">
              <Button variant="default" onClick={handleClose}>
                나중에
              </Button>
              <Button
                variant="filled"
                color="blue"
                leftSection={<IconExternalLink size={15} />}
                onClick={() => void handleOpenDmg()}
              >
                DMG 다운로드 열기
              </Button>
            </Group>
          </>
        )}

        {manualMode && (status === 'checking' || status === 'available') && (
          <Stack gap="xs">
            <Text size="sm">새로운 업데이트가 있는지 확인하고 있습니다…</Text>
            <Progress value={100} animated size="sm" radius="xl" />
          </Stack>
        )}

        {manualMode && status === 'downloading' && (
          <Stack gap="xs">
            <Group justify="space-between">
              <Text size="sm">새 버전({nextVersion}) 다운로드 중…</Text>
              <Text size="xs" fw={600} c="blue">
                {Math.round(state?.percent ?? 0)}%
              </Text>
            </Group>
            <Progress value={state?.percent ?? 0} animated size="sm" radius="xl" />
          </Stack>
        )}

        {manualMode && status === 'not-available' && (
          <>
            <Alert color="teal" variant="light" icon={<IconCheck size={16} />}>
              현재 최신 버전({currentVersion})을 사용 중입니다.
            </Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={handleClose}>
                닫기
              </Button>
            </Group>
          </>
        )}

        {manualMode && status === 'idle' && (
          <>
            <Alert color="gray" variant="light" icon={<IconAlertCircle size={16} />}>
              {state?.message || '현재 환경에서는 자동 업데이트를 지원하지 않습니다.'}
            </Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={handleClose}>
                닫기
              </Button>
            </Group>
          </>
        )}

        {manualMode && status === 'error' && (
          <>
            <Alert color="red" variant="light" icon={<IconAlertCircle size={16} />}>
              업데이트 확인 중 오류가 발생했습니다: {state?.message || '알 수 없는 오류'}
            </Alert>
            <Group justify="flex-end" gap="xs">
              <Button variant="default" onClick={handleClose}>
                닫기
              </Button>
              <Button
                variant="light"
                color="blue"
                onClick={() => void updater.checkForUpdates()}
              >
                다시 시도
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
