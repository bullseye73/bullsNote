import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Menu,
  Paper,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  useComputedColorScheme,
} from '@mantine/core';
import {
  IconChevronDown,
  IconChevronRight,
  IconChevronsDown,
  IconChevronsUp,
  IconCloudUpload,
  IconCopy,
  IconDots,
  IconExternalLink,
  IconGripVertical,
  IconIndentDecrease,
  IconIndentIncrease,
  IconLayoutList,
  IconList,
  IconBellRinging,
  IconCalendar,
  IconCalendarEvent,
  IconChecks,
  IconMessageCircle,
  IconPin,
  IconPlus,
  IconStar,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useState, useCallback, useMemo, useEffect } from 'react';
import { Note, PastelColorConfig, PASTEL_COLORS, flattenProjectTree, getPastelConfig, TreeNode } from '../model/Note';
import { useNotes } from '../controller/NotesController';
import { getSearchSnippet } from '../model/SearchService';
import { HighlightText } from './HighlightText';
import { formatDateTimeIso } from '../model/dateUtils';
import {
  isSystemGroupNote,
  GROUP_ID_TO_STATUS,
  TODO_PROJECT_ID,
  TODO_GROUPS,
  getEffectiveTodoStatus,
} from '../model/TodoService';
import { buildNoteHierarchy, cleanExcerpt } from '../model/treeUtils';
import { GoogleDriveService } from '../model/GoogleDriveService';
import { getDueDateBadgeInfo } from '../model/PlannerService';

const COLLAPSE_MAP_STORAGE_KEY = 'bullsnote.notes.collapseMap.v1';
const COMPACT_DENSITY_STORAGE_KEY = 'bullsnote.notes.compactDensity';

function countNewNodeDescendants(node: TreeNode, newIds: Set<string>): number {
  let count = 0;
  for (const child of node.children) {
    if (newIds.has(child.note.id)) {
      count += 1;
    }
    if (child.children.length > 0) {
      count += countNewNodeDescendants(child, newIds);
    }
  }
  return count;
}

function RowActions({
  id,
  hasChildren,
  hasPrevSibling,
  hasParent,
  active,
  colorCfg,
  descendantCount = 0,
}: {
  id: string;
  hasChildren: boolean;
  hasPrevSibling: boolean;
  hasParent: boolean;
  active: boolean;
  colorCfg: PastelColorConfig;
  descendantCount?: number;
}) {
  const {
    create,
    duplicate,
    remove,
    openNoteInNewWindow,
    togglePin,
    toggleFavorite,
    indent,
    outdent,
    updateColor,
    changeTodoStatus,
    todoStatusOrder,
    todoStatusLabels,
    customTodoStatuses,
    notes,
    projects,
    projectTree,
    moveNoteToProject,
  } = useNotes();
  const note = notes.find((n) => n.id === id);
  if (!note) return null;
  const isNoteLocked = false;
  const isSystemGroup = isSystemGroupNote(note);
  const isTodoItem = !isSystemGroup && note.projectId === TODO_PROJECT_ID;

  const handleDelete = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const msg = hasChildren
      ? `"${note.title}"과 하위 ${descendantCount}개 노트를 모두 삭제할까요?`
      : `"${note.title}" 노트를 삭제할까요?`;
    if (window.confirm(msg)) {
      remove(id);
    }
  };

  return (
    <Group
      gap={2}
      wrap="nowrap"
      className="note-row-actions"
      onClick={(e) => e.stopPropagation()}
    >
      {/* 생성: 하위 노트 추가 */}
      <Tooltip label="하위 노트 추가">
        <ActionIcon
          size="xs"
          variant="subtle"
          onClick={() => create(id)}
          aria-label="하위 노트 추가"
          style={{
            color: active ? '#087f5b' : 'var(--mantine-color-green-6)',
            backgroundColor: active ? 'rgba(8, 127, 91, 0.12)' : undefined,
          }}
        >
          <IconPlus size={13} />
        </ActionIcon>
      </Tooltip>
      {/* 이동: 들여쓰기 (데스크톱 인라인 노출, 모바일은 ⋯ 메뉴 내 제공) */}
      <Tooltip
        label={
          isSystemGroup
            ? '시스템 그룹 노트는 이동할 수 없습니다'
            : isNoteLocked
            ? '잠긴 상태에서는 이동할 수 없습니다'
            : '들여쓰기 (이전 형제의 자식으로)'
        }
      >
        <ActionIcon
          size="xs"
          variant="subtle"
          className="desktop-row-action"
          disabled={isSystemGroup || !hasPrevSibling || isNoteLocked}
          onClick={() => indent(id)}
          aria-label="들여쓰기"
          style={{
            color: active
              ? !isSystemGroup && hasPrevSibling && !isNoteLocked
                ? colorCfg.iconColor
                : 'rgba(0,0,0,0.25)'
              : undefined,
          }}
        >
          <IconIndentIncrease size={13} />
        </ActionIcon>
      </Tooltip>
      {/* 이동: 내어쓰기 */}
      <Tooltip
        label={
          isSystemGroup
            ? '시스템 그룹 노트는 이동할 수 없습니다'
            : isNoteLocked
            ? '잠긴 상태에서는 이동할 수 없습니다'
            : '내어쓰기 (부모와 같은 레벨로)'
        }
      >
        <ActionIcon
          size="xs"
          variant="subtle"
          className="desktop-row-action"
          disabled={isSystemGroup || !hasParent || isNoteLocked}
          onClick={() => outdent(id)}
          aria-label="내어쓰기"
          style={{
            color: active
              ? !isSystemGroup && hasParent && !isNoteLocked
                ? colorCfg.iconColor
                : 'rgba(0,0,0,0.25)'
              : undefined,
          }}
        >
          <IconIndentDecrease size={13} />
        </ActionIcon>
      </Tooltip>
      {/* 상태: 상단 고정 */}
      <Tooltip
        label={
          isSystemGroup
            ? '시스템 그룹은 항상 상단에 고정됩니다'
            : isNoteLocked
            ? '잠긴 상태에서는 변경할 수 없습니다'
            : note.pinned
            ? '핀 해제'
            : '상단 고정'
        }
      >
        <ActionIcon
          size="xs"
          variant={note.pinned ? 'filled' : 'subtle'}
          color={note.pinned ? 'blue' : undefined}
          className="desktop-row-action"
          disabled={isSystemGroup || isNoteLocked}
          onClick={() => togglePin(id)}
          aria-label="핀"
          style={{
            color: !note.pinned && active ? colorCfg.iconColor : undefined,
            backgroundColor: note.pinned && active ? colorCfg.border : undefined,
          }}
        >
          <IconPin size={13} />
        </ActionIcon>
      </Tooltip>
      {/* 상태: 즐겨찾기 */}
      <Tooltip
        label={
          isSystemGroup
            ? '시스템 그룹은 즐겨찾기 대상이 아닙니다'
            : isNoteLocked
            ? '잠긴 상태에서는 변경할 수 없습니다'
            : note.favorite
            ? '즐겨찾기 해제'
            : '즐겨찾기 등록'
        }
      >
        <ActionIcon
          size="xs"
          variant={note.favorite ? 'filled' : 'subtle'}
          color={note.favorite ? 'yellow' : undefined}
          className="desktop-row-action"
          disabled={isSystemGroup || isNoteLocked}
          onClick={() => toggleFavorite(id)}
          aria-label="즐겨찾기"
          style={{
            color: !note.favorite && active ? colorCfg.iconColor : undefined,
          }}
        >
          <IconStar size={13} />
        </ActionIcon>
      </Tooltip>
      {/* 삭제 버튼 (시스템 그룹 제외) */}
      {!isSystemGroup && (
        <Tooltip label={hasChildren ? `삭제 (하위 ${descendantCount}개 포함)` : '노트 삭제'}>
          <ActionIcon
            size="xs"
            variant="subtle"
            color="red"
            className="desktop-row-action"
            disabled={isNoteLocked}
            onClick={handleDelete}
            aria-label="삭제"
            style={{
              color: active ? '#c92a2a' : 'var(--mantine-color-red-6)',
            }}
          >
            <IconTrash size={13} />
          </ActionIcon>
        </Tooltip>
      )}
      {/* 관리 메뉴 */}
      <Menu position="bottom-end" withArrow shadow="md" withinPortal disabled={isNoteLocked}>
        <Menu.Target>
          <ActionIcon
            size="xs"
            variant="subtle"
            disabled={isNoteLocked}
            aria-label="노트 관리 메뉴"
            style={{
              color: active ? colorCfg.iconColor : undefined,
            }}
          >
            <IconDots size={13} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {isTodoItem && (
            <>
              <Menu.Label>할일 상태 변경</Menu.Label>
              {todoStatusOrder.map((status) => {
                const builtinGroup = TODO_GROUPS.find((g) => g.status === status);
                const customStatus = customTodoStatuses.find((s) => s.id === status);
                const curStatus = getEffectiveTodoStatus(note, notes);
                const label = builtinGroup
                  ? builtinGroup.title
                  : todoStatusLabels[status] || customStatus?.label || status;
                return (
                  <Menu.Item
                    key={status}
                    onClick={() => changeTodoStatus(id, status, true)}
                    style={{ fontWeight: curStatus === status ? 700 : 400 }}
                  >
                    {label} {curStatus === status ? '✓' : ''}
                  </Menu.Item>
                );
              })}
              <Menu.Divider />
            </>
          )}
          {!isSystemGroup && (
            <>
              <Menu.Label>노트 색상 변경</Menu.Label>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(8, 1fr)',
                  gap: 6,
                  padding: '6px 8px',
                  minWidth: 260,
                }}
              >
                {Object.values(PASTEL_COLORS).map((c) => {
                  const isCurrent = (note.color || 'blue') === c.id;
                  return (
                    <Tooltip key={c.id} label={c.name} position="top" withArrow>
                      <ActionIcon
                        size="sm"
                        radius="xl"
                        onClick={() => updateColor(id, c.id)}
                        style={{
                          backgroundColor: c.bg,
                          border: `2px solid ${c.border}`,
                          boxShadow: isCurrent ? `0 0 0 2px ${c.textColor}` : undefined,
                          transform: isCurrent ? 'scale(1.2)' : 'none',
                          transition: 'all 0.15s ease',
                        }}
                      />
                    </Tooltip>
                  );
                })}
              </div>
              <Menu.Divider />
            </>
          )}
          <Menu.Label>노트 관리 및 계층 제어</Menu.Label>
          {!isSystemGroup && (
            <Menu.Item
              leftSection={<IconExternalLink size={14} />}
              onClick={() => openNoteInNewWindow(id)}
            >
              새 창에서 열기
            </Menu.Item>
          )}
          <Menu.Item leftSection={<IconPlus size={14} />} onClick={() => create(id)}>
            하위 노트(할일) 추가
          </Menu.Item>
          {!isSystemGroup && (
            <>
              <Menu.Item
                leftSection={<IconIndentIncrease size={14} />}
                disabled={!hasPrevSibling}
                onClick={() => indent(id)}
              >
                들여쓰기 (하위로 이동)
              </Menu.Item>
              <Menu.Item
                leftSection={<IconIndentDecrease size={14} />}
                disabled={!hasParent}
                onClick={() => outdent(id)}
              >
                내어쓰기 (상위로 이동)
              </Menu.Item>
              <Menu.Item
                leftSection={<IconPin size={14} />}
                onClick={() => togglePin(id)}
              >
                {note.pinned ? '상단 고정 해제' : '상단 고정'}
              </Menu.Item>
              <Menu.Item
                leftSection={<IconStar size={14} />}
                onClick={() => toggleFavorite(id)}
              >
                {note.favorite ? '즐겨찾기 해제' : '즐겨찾기 등록'}
              </Menu.Item>
              <Menu.Item leftSection={<IconCopy size={14} />} onClick={() => duplicate(id)}>
                복제
              </Menu.Item>
            </>
          )}
          {/* 시스템 그룹 노트인 경우 이동/삭제 차단 */}
          {!isSystemGroup && projects.length > 1 && (
            <>
              <Menu.Divider />
              <Menu.Label>폴더(프로젝트) 이동</Menu.Label>
              {flattenProjectTree(projectTree)
                .filter((item) => item.project.id !== (note.projectId || 'default'))
                .map(({ project: p, depth }) => (
                  <Menu.Item
                    key={p.id}
                    leftSection={
                      depth > 0 || p.icon ? (
                        <span style={{ fontSize: 14, paddingLeft: depth * 12 }}>
                          {depth > 0 ? '└ ' : ''}
                          {p.icon || ''}
                        </span>
                      ) : undefined
                    }
                    onClick={() => moveNoteToProject(id, p.id)}
                  >
                    {p.name}
                  </Menu.Item>
                ))}
            </>
          )}
          {!isSystemGroup && (
            <>
              <Menu.Divider />
              <Menu.Item
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={handleDelete}
              >
                삭제{hasChildren ? ` (하위 ${descendantCount}개 포함)` : ''}
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}

function TreeRow({
  node,
  depth,
  prevSibling,
  isNodeCollapsed,
  onToggle,
  compactDensity,
  draggingId,
  dropTargetId,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  descendantCounts,
}: {
  node: TreeNode;
  depth: number;
  prevSibling: boolean;
  isNodeCollapsed: (note: Note) => boolean;
  onToggle: (id: string, currentCollapsed: boolean) => void;
  compactDensity: boolean;
  draggingId: string | null;
  dropTargetId: string | null;
  onDragStart: (id: string, e: React.DragEvent) => void;
  onDragOver: (id: string, e: React.DragEvent) => void;
  onDragLeave: (id: string, e: React.DragEvent) => void;
  onDrop: (id: string, e: React.DragEvent) => void;
  onDragEnd: () => void;
  descendantCounts: Map<string, number>;
}) {
  const { selectedId, select, notes, changeTodoStatus, newNoteIds } = useNotes();
  const scheme = useComputedColorScheme('light', { getInitialValueInEffect: true });
  const isDark = scheme === 'dark';

  const n = node.note;
  const isSystemGroup = isSystemGroupNote(n);
  const isTodoItem = !isSystemGroup && n.projectId === TODO_PROJECT_ID;
  const effectiveTodoStatus = isTodoItem ? getEffectiveTodoStatus(n, notes) : undefined;
  const isTodoDone = effectiveTodoStatus === 'done';
  const active = !isSystemGroup && n.id === selectedId;
  const isCollapsed = isNodeCollapsed(n);
  const isNew = !isSystemGroup && newNoteIds.has(n.id);
  const newChildrenCount =
    node.children.length > 0 && newNoteIds.size > 0
      ? countNewNodeDescendants(node, newNoteIds)
      : 0;
  const cfg = getPastelConfig(n.color);

  const isNoteLocked = false;

  const isDragging = draggingId === n.id;
  const isOver = dropTargetId === n.id && draggingId !== n.id;
  const canDrag = !isSystemGroup && !isNoteLocked;

  return (
    <>
      <div style={{ position: 'relative', paddingLeft: depth * 14 }}>
        {depth > 0 &&
          Array.from({ length: depth }).map((_, level) => (
            <span
              key={level}
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: level * 14 + 6,
                top: -4,
                bottom: -4,
                width: 1,
                backgroundColor: 'var(--bn-border-subtle)',
                pointerEvents: 'none',
              }}
            />
          ))}
        <Card
          withBorder
          radius="md"
          shadow={active ? 'xs' : 'none'}
          data-active={active}
          className={`note-card-item ${active ? 'active-pastel-card' : 'inactive-note-card'}`}
          draggable={canDrag}
          onDragStart={(e) => {
            if (canDrag) onDragStart(n.id, e);
          }}
          onDragEnd={onDragEnd}
          onDragOver={(e) => onDragOver(n.id, e)}
          onDragLeave={(e) => onDragLeave(n.id, e)}
          onDrop={(e) => onDrop(n.id, e)}
          style={{
            cursor: isSystemGroup ? 'pointer' : isDragging ? 'grabbing' : 'grab',
            borderColor: isOver
              ? 'var(--mantine-color-blue-5)'
              : active
              ? cfg.border
              : isNew
              ? 'var(--mantine-color-blue-4)'
              : 'var(--bn-border-subtle)',
          borderLeft: isOver
            ? '5px solid var(--mantine-color-blue-5)'
            : active
            ? `4px solid ${cfg.border}`
            : `3px solid ${cfg.border}`,
          background: isOver
            ? isDark
              ? 'rgba(34, 139, 230, 0.22)'
              : 'rgba(231, 245, 255, 0.9)'
            : active
            ? cfg.bg
            : isNew
            ? isDark
              ? 'rgba(34, 139, 230, 0.08)'
              : 'rgba(231, 245, 255, 0.5)'
            : 'var(--bn-card-bg)',
          opacity: isDragging ? 0.35 : 1,
          transform: isOver ? 'scale(1.01)' : 'none',
          outline: isOver
            ? isDark
              ? '2px dashed var(--mantine-color-blue-4)'
              : '2px dashed var(--mantine-color-blue-6)'
            : undefined,
          outlineOffset: isOver ? '-2px' : undefined,
        }}
        onClick={() => {
          if (isSystemGroup) {
            onToggle(n.id, isCollapsed);
          } else {
            select(n.id);
          }
        }}
        py={4}
        px="xs"
      >
        {/* 1줄: 드래그 핸들 + 펼치기/접기 + 제목 + 상태/알람/자식수 뱃지 + 액션 버튼 */}
        <Group justify="space-between" wrap="nowrap" gap={4}>
          <Group gap={4} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
            {canDrag && (
              <Tooltip label="드래그하여 다른 상태나 위치로 이동" position="left" withArrow>
                <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <IconGripVertical
                    size={13}
                    style={{
                      color: active ? cfg.iconColor : 'var(--mantine-color-dimmed)',
                      opacity: 0.4,
                      cursor: 'grab',
                      flexShrink: 0,
                    }}
                  />
                </span>
              </Tooltip>
            )}
            {node.children.length > 0 ? (
              <ActionIcon
                size="xs"
                variant="subtle"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(n.id, isCollapsed);
                }}
                aria-label={isCollapsed ? '펼치기' : '접기'}
                style={{
                  color: active ? cfg.iconColor : undefined,
                  flexShrink: 0,
                }}
              >
                {isCollapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
              </ActionIcon>
            ) : (
              <span style={{ width: canDrag ? 6 : 18, flexShrink: 0 }} />
            )}
            {isTodoItem && (
              <Tooltip label={isTodoDone ? '완료 해제 (To Do로 복귀)' : '완료(Done) 처리 (원본 노트 체크박스 연동)'}>
                <span
                  style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    size="xs"
                    color="teal"
                    checked={isTodoDone}
                    onChange={(e) => {
                      e.stopPropagation();
                      changeTodoStatus(n.id, e.currentTarget.checked ? 'done' : 'todo');
                    }}
                    aria-label="할일 완료 체크"
                    styles={{ input: { cursor: 'pointer' } }}
                  />
                </span>
              </Tooltip>
            )}
            <Text
              fw={active ? 600 : 500}
              truncate
              size="sm"
              style={{
                color: active ? cfg.textColor : undefined,
                textDecoration: isTodoDone ? 'line-through' : undefined,
                opacity: isTodoDone ? 0.8 : 1,
                minWidth: 0,
                letterSpacing: '-0.15px',
              }}
            >
              {n.title || '제목 없음'}
            </Text>
            {isNew && (
              <Badge
                size="xs"
                variant="filled"
                color="blue"
                radius="sm"
                style={{ flexShrink: 0, paddingLeft: 4, paddingRight: 4 }}
              >
                NEW
              </Badge>
            )}
            {n.pinned && !isSystemGroup && (
              <IconPin
                size={12}
                style={{
                  color: active ? cfg.iconColor : 'var(--mantine-color-blue-5)',
                  flexShrink: 0,
                  opacity: 0.85,
                }}
              />
            )}
            {n.favorite && !isSystemGroup && (
              <IconStar
                size={12}
                style={{
                  color: 'var(--mantine-color-yellow-5)',
                  flexShrink: 0,
                }}
              />
            )}
            {(n.comments?.length ?? 0) > 0 && !isSystemGroup && (
              <Tooltip label={`댓글 ${n.comments!.length}개`}>
                <Group gap={2} wrap="nowrap" style={{ flexShrink: 0, color: 'var(--mantine-color-teal-6)' }}>
                  <IconMessageCircle size={12} />
                  <Text size="11px" fw={600}>
                    {n.comments!.length}
                  </Text>
                </Group>
              </Tooltip>
            )}
            {n.systemGroupType && (
              <Badge size="xs" variant="light" color={n.color || 'blue'} style={{ flexShrink: 0 }}>
                그룹
              </Badge>
            )}
            {isTodoItem &&
              n.todoMeta?.dueDate &&
              (() => {
                const dBadge = getDueDateBadgeInfo(n.todoMeta.dueDate, effectiveTodoStatus);
                if (!dBadge) return null;
                return (
                  <Tooltip
                    label={`일정: ${n.todoMeta.startDate || ''} ~ ${n.todoMeta.dueDate} (${
                      n.todoMeta.durationDays || 1
                    }일)`}
                  >
                    <Badge
                      size="xs"
                      color={dBadge.color}
                      variant={dBadge.isOverdue ? 'filled' : 'light'}
                      style={{ flexShrink: 0, paddingLeft: 4, paddingRight: 4 }}
                    >
                      {dBadge.label}
                    </Badge>
                  </Tooltip>
                );
              })()}
            {!isSystemGroup && GoogleDriveService.isNoteUnsynced(n) && (
              <Tooltip label="Google Drive에 아직 백업되지 않은 변경사항이 있습니다 (Drive 수동 백업 시 사라집니다)">
                <Badge
                  size="xs"
                  variant="light"
                  color="orange"
                  leftSection={<IconCloudUpload size={10} />}
                  style={{ flexShrink: 0, paddingLeft: 4, paddingRight: 5 }}
                >
                  백업안됨
                </Badge>
              </Tooltip>
            )}
            {n.reminder && !n.reminder.dismissed && (
              <Tooltip
                label={`알람: ${new Date(n.reminder.targetAt).toLocaleString('ko-KR', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}${n.reminder.repeat !== 'none' ? ' (반복)' : ''}`}
              >
                <IconBellRinging
                  size={13}
                  style={{
                    color: active ? cfg.textColor : 'var(--mantine-color-blue-5)',
                    flexShrink: 0,
                  }}
                />
              </Tooltip>
            )}
            {isCollapsed && newChildrenCount > 0 && (
              <Tooltip label={`접힌 하위 항목 중 새 항목 ${newChildrenCount}개`}>
                <Badge
                  size="xs"
                  variant="filled"
                  color="blue"
                  radius="sm"
                  style={{ flexShrink: 0, paddingLeft: 5, paddingRight: 5 }}
                >
                  +{newChildrenCount} NEW
                </Badge>
              </Tooltip>
            )}
            {node.children.length > 0 && (
              <Badge
                size="xs"
                variant={active ? 'filled' : 'light'}
                style={{
                  flexShrink: 0,
                  backgroundColor: active ? cfg.badgeBg : undefined,
                  color: active ? cfg.badgeColor : undefined,
                  border: 'none',
                }}
              >
                {node.children.length}
              </Badge>
            )}
          </Group>
          <RowActions
            id={n.id}
            hasChildren={node.children.length > 0}
            hasPrevSibling={prevSibling}
            hasParent={n.parentId !== null && !isSystemGroupNote(n.parentId)}
            active={active}
            colorCfg={cfg}
            descendantCount={descendantCounts.get(n.id) ?? 0}
          />
        </Group>

        {/* 2줄: 작성일시와 상세 내용만 정제하여 1줄로 컴팩트하게 표시 */}
        {!compactDensity && (
        <Group gap={6} wrap="nowrap" mt={2} pl={canDrag ? 30 : 20} style={{ minWidth: 0, overflow: 'hidden' }}>
          {n.systemGroupType ? (
            <Text
              size="xs"
              truncate
              c={active ? undefined : 'dimmed'}
              style={{ color: active ? cfg.dimmedColor : undefined }}
            >
              {cleanExcerpt(n.content, n.title) || `${n.title} 그룹`}
            </Text>
          ) : (
            <>
              <Text
                size="xs"
                style={{
                  fontSize: 11,
                  flexShrink: 0,
                  color: active ? cfg.dimmedColor : 'var(--mantine-color-dimmed)',
                }}
              >
                {formatDateTimeIso(new Date(n.createdAt))}
              </Text>
              {(() => {
                const detail = cleanExcerpt(n.content, n.title);
                if (!detail) return null;
                return (
                  <>
                    <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                      ·
                    </Text>
                    <Text
                      size="xs"
                      truncate
                      c={active ? undefined : 'dimmed'}
                      style={{ color: active ? cfg.dimmedColor : undefined, minWidth: 0, flex: 1 }}
                    >
                      {detail}
                    </Text>
                  </>
                );
              })()}
            </>
          )}
        </Group>
        )}
      </Card>
      </div>
      {!isCollapsed &&
        node.children.map((c, i) => (
          <TreeRow
            key={c.note.id}
            node={c}
            depth={depth + 1}
            prevSibling={i > 0}
            isNodeCollapsed={isNodeCollapsed}
            onToggle={onToggle}
            compactDensity={compactDensity}
            draggingId={draggingId}
            dropTargetId={dropTargetId}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            onDragEnd={onDragEnd}
            descendantCounts={descendantCounts}
          />
        ))}
    </>
  );
}

export function NoteListView() {
  const {
    tree,
    flat,
    isFiltering,
    selectedId,
    select,
    selectedDate,
    setSelectedDate,
    openOrCreateDailyNote,
    notes,
    projects,
    searchTokens,
    searchScope,
    changeTodoStatus,
    setParent,
    newNoteIds,
    newNotesCount,
    newOnlyFilter,
    toggleNewOnlyFilter,
    setNewOnlyFilter,
    markAllNewAsSeen,
  } = useNotes();
  const scheme = useComputedColorScheme('light', { getInitialValueInEffect: true });
  const isDark = scheme === 'dark';
  const [collapseMap, setCollapseMap] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_MAP_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, boolean>;
        }
      }
    } catch { }
    return {};
  });
  const [compactDensity, setCompactDensity] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COMPACT_DENSITY_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_MAP_STORAGE_KEY, JSON.stringify(collapseMap));
    } catch { }
  }, [collapseMap]);

  useEffect(() => {
    try {
      localStorage.setItem(COMPACT_DENSITY_STORAGE_KEY, String(compactDensity));
    } catch { }
  }, [compactDensity]);

  // O(N)으로 전체 계층 구조 및 자손 수를 1회만 계산
  const hierarchy = useMemo(() => buildNoteHierarchy(notes), [notes]);

  const isNodeCollapsed = useCallback(
    (note: Note): boolean => {
      if (Object.prototype.hasOwnProperty.call(collapseMap, note.id)) {
        return Boolean(collapseMap[note.id]);
      }
      if (Boolean(note.systemGroupType)) {
        return true;
      }
      return false;
    },
    [collapseMap]
  );

  const toggle = useCallback((id: string, currentCollapsed: boolean) => {
    setCollapseMap((prev) => ({
      ...prev,
      [id]: !currentCollapsed,
    }));
  }, []);

  const expandableNodes = useMemo(() => {
    const list: Note[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const item of nodes) {
        if (item.children.length > 0 || Boolean(item.note.systemGroupType)) {
          list.push(item.note);
        }
        if (item.children.length > 0) {
          walk(item.children);
        }
      }
    };
    walk(tree);
    return list;
  }, [tree]);

  const collapseAll = useCallback(() => {
    if (expandableNodes.length === 0) return;
    setCollapseMap((prev) => {
      const next = { ...prev };
      for (const n of expandableNodes) {
        next[n.id] = true;
      }
      return next;
    });
  }, [expandableNodes]);

  const expandAll = useCallback(() => {
    if (expandableNodes.length === 0) return;
    setCollapseMap((prev) => {
      const next = { ...prev };
      for (const n of expandableNodes) {
        next[n.id] = false;
      }
      return next;
    });
  }, [expandableNodes]);

  const handleDragStart = useCallback((id: string, e: React.DragEvent) => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingId(id);
  }, []);

  const handleDragOver = useCallback((id: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropTargetId((prev) => (prev !== id ? id : prev));
  }, []);

  const handleDragLeave = useCallback((id: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetId((prev) => (prev === id ? null : prev));
  }, []);

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDropTargetId(null);
  }, []);

  const handleDrop = useCallback(
    (targetId: string, e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const draggedId = e.dataTransfer.getData('text/plain') || draggingId;
      setDraggingId(null);
      setDropTargetId(null);

      if (!draggedId || draggedId === targetId) return;

      const draggedNote = notes.find((n) => n.id === draggedId);
      const targetNote = notes.find((n) => n.id === targetId);
      if (!draggedNote || !targetNote) return;

      // 시스템 그룹 노트(To Do, Doing, Done, Drop)는 드래그하여 이동할 수 없음
      if (isSystemGroupNote(draggedNote)) return;

      // 1) 대상이 할일 관리 시스템 그룹 카드 본체인 경우 (To Do, Doing, Done, Drop) -> 해당 그룹 루트로 이동 및 상태 변경
      const targetGroupStatus = GROUP_ID_TO_STATUS[targetNote.id];
      if (targetGroupStatus) {
        changeTodoStatus(draggedId, targetGroupStatus, true);
        setCollapseMap((prev) =>
          prev[targetId] === false ? prev : { ...prev, [targetId]: false }
        );
        return;
      }

      // 2) 할일 카드 또는 일반 노트에 드롭한 경우: 순환 참조 방지 후 해당 카드의 하위(자식)로 계층 이동
      if (hierarchy.isDescendant(draggedId, targetId)) {
        return;
      }
      setParent(draggedId, targetId);
      setCollapseMap((prev) =>
        prev[targetId] === false ? prev : { ...prev, [targetId]: false }
      );
    },
    [draggingId, notes, changeTodoStatus, setParent, hierarchy]
  );

  if (isFiltering) {
    if (flat.length === 0) {
      if (selectedDate) {
        return (
          <Stack align="center" justify="center" h="100%" gap="sm" p="xl">
            <IconCalendar size={36} color="var(--mantine-color-blue-5)" style={{ opacity: 0.6 }} />
            <Text fw={600} size="sm">
              {selectedDate}에 작성된 노트가 없습니다.
            </Text>
            <Button
              size="xs"
              variant="light"
              color="blue"
              leftSection={<IconCalendarEvent size={14} />}
              onClick={() => openOrCreateDailyNote(selectedDate)}
            >
              {selectedDate} 데일리 노트 작성하기
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              onClick={() => setSelectedDate(null)}
            >
              날짜 필터 해제
            </Button>
          </Stack>
        );
      }
      if (newOnlyFilter) {
        return (
          <Stack align="center" justify="center" h="100%" gap="xs" p="xl">
            <Text c="dimmed" size="sm">
              새로운 미확인 항목이 없습니다.
            </Text>
            <Button
              size="compact-xs"
              variant="light"
              color="blue"
              onClick={() => setNewOnlyFilter(false)}
            >
              전체 목록으로 돌아가기
            </Button>
          </Stack>
        );
      }
      return (
        <Stack align="center" justify="center" h="100%" gap="xs" p="xl">
          <Text c="dimmed" size="sm">
            조건에 맞는 노트가 없습니다.
          </Text>
        </Stack>
      );
    }
    return (
      <ScrollArea h="100%" type="auto">
        <Stack gap={4} p="xs">
          <Group justify="space-between" gap={4} wrap="nowrap">
            <Group gap={4} wrap="nowrap">
              {(newNotesCount > 0 || newOnlyFilter) && (
                <>
                  <Tooltip label={newOnlyFilter ? '새 항목 필터 해제' : '새 항목만 모아보기'}>
                    <Button
                      size="compact-xs"
                      variant={newOnlyFilter ? 'filled' : 'light'}
                      color="blue"
                      onClick={toggleNewOnlyFilter}
                      styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
                    >
                      NEW {newNotesCount}
                    </Button>
                  </Tooltip>
                  {newNotesCount > 0 && (
                    <Tooltip label="모든 새 항목 확인 처리">
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="gray"
                        leftSection={<IconChecks size={12} />}
                        onClick={markAllNewAsSeen}
                        styles={{ root: { fontSize: 11, height: 22, paddingLeft: 5, paddingRight: 5 } }}
                      >
                        모두 확인
                      </Button>
                    </Tooltip>
                  )}
                </>
              )}
            </Group>
            <Tooltip label={compactDensity ? '기본 2줄 보기로 전환' : '컴팩트 1줄 보기로 전환'}>
              <Button
                size="compact-xs"
                variant={compactDensity ? 'light' : 'subtle'}
                color={compactDensity ? 'blue' : 'gray'}
                leftSection={compactDensity ? <IconList size={12} /> : <IconLayoutList size={12} />}
                onClick={() => setCompactDensity((prev) => !prev)}
                styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
              >
                컴팩트 보기
              </Button>
            </Tooltip>
          </Group>
          {selectedDate && (
            <Paper
              p="xs"
              withBorder
              radius="md"
              style={{
                backgroundColor: 'var(--bn-card-active)',
                borderColor: 'var(--bn-border-subtle)',
              }}
            >
              <Group justify="space-between" align="center" wrap="nowrap">
                <Group gap={6} wrap="nowrap" style={{ overflow: 'hidden' }}>
                  <IconCalendar size={14} color="var(--mantine-color-blue-6)" />
                  <Text size="xs" fw={600} truncate>
                    {selectedDate} 작성된 노트
                  </Text>
                  <Badge size="xs" variant="light" color="blue">
                    {flat.length}개
                  </Badge>
                </Group>
                <Group gap={2} wrap="nowrap">
                  <Tooltip label="해당 날짜 데일리 노트 열기 (Daily Note 프로젝트)">
                    <ActionIcon
                      size="xs"
                      variant="light"
                      color="blue"
                      onClick={() => openOrCreateDailyNote(selectedDate)}
                      aria-label="데일리 노트 열기"
                    >
                      <IconCalendarEvent size={12} />
                    </ActionIcon>
                  </Tooltip>
                  <Tooltip label="날짜 필터 해제">
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="gray"
                      onClick={() => setSelectedDate(null)}
                      aria-label="날짜 필터 해제"
                    >
                      <IconX size={12} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
              </Group>
            </Paper>
          )}
          {flat.map((n) => {
            const active = n.id === selectedId;
            const isNew = !isSystemGroupNote(n) && newNoteIds.has(n.id);
            const cfg = getPastelConfig(n.color);
            const proj = projects.find((p) => p.id === (n.projectId || 'default'));
            const snippet = getSearchSnippet(n.content, searchTokens);

            return (
              <Card
                key={n.id}
                withBorder
                radius="md"
                shadow={active ? 'xs' : 'none'}
                data-active={active}
                className={`note-card-item ${active ? 'active-pastel-card' : 'inactive-note-card'}`}
                style={{
                  cursor: 'pointer',
                  borderColor: active
                    ? cfg.border
                    : isNew
                    ? 'var(--mantine-color-blue-4)'
                    : 'var(--bn-border-subtle)',
                  borderLeft: active ? `4px solid ${cfg.border}` : `3px solid ${cfg.border}`,
                  background: active
                    ? cfg.bg
                    : isNew
                    ? isDark
                      ? 'rgba(34, 139, 230, 0.08)'
                      : 'rgba(231, 245, 255, 0.5)'
                    : 'var(--bn-card-bg)',
                }}
                onClick={() => select(n.id)}
                py={4}
                px="xs"
              >
                {/* 1줄: 제목 + 프로젝트/알람 배지 */}
                <Group justify="space-between" align="center" wrap="nowrap" gap={4}>
                  <Group gap={6} wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
                    {(searchScope === 'all' || newOnlyFilter) && proj && (
                      <Badge size="xs" variant="light" color="gray" style={{ flexShrink: 0 }}>
                        {proj.icon ? `${proj.icon} ${proj.name}` : `📁 ${proj.name}`}
                      </Badge>
                    )}
                    <Text
                      fw={active ? 600 : 500}
                      truncate
                      size="sm"
                      style={{ color: active ? cfg.textColor : undefined, minWidth: 0 }}
                    >
                      <HighlightText text={n.title || '제목 없음'} tokens={searchTokens} />
                    </Text>
                    {isNew && (
                      <Badge
                        size="xs"
                        variant="filled"
                        color="blue"
                        radius="sm"
                        style={{ flexShrink: 0, paddingLeft: 4, paddingRight: 4 }}
                      >
                        NEW
                      </Badge>
                    )}
                    {!isSystemGroupNote(n) && GoogleDriveService.isNoteUnsynced(n) && (
                      <Tooltip label="Google Drive에 아직 백업되지 않은 변경사항이 있습니다 (Drive 수동 백업 시 사라집니다)">
                        <Badge
                          size="xs"
                          variant="light"
                          color="orange"
                          leftSection={<IconCloudUpload size={10} />}
                          style={{ flexShrink: 0, paddingLeft: 4, paddingRight: 5 }}
                        >
                          백업안됨
                        </Badge>
                      </Tooltip>
                    )}
                  </Group>
                  {n.reminder && !n.reminder.dismissed && (
                    <Tooltip
                      label={`알람: ${new Date(n.reminder.targetAt).toLocaleString('ko-KR', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}${n.reminder.repeat !== 'none' ? ' (반복)' : ''}`}
                    >
                      <IconBellRinging
                        size={13}
                        style={{
                          color: active ? cfg.textColor : 'var(--mantine-color-blue-5)',
                          flexShrink: 0,
                        }}
                      />
                    </Tooltip>
                  )}
                </Group>

                {/* 2줄: 작성일시와 상세내용/스니펫만 1줄로 표시 */}
                {!compactDensity && (
                <Group gap={6} wrap="nowrap" mt={2} style={{ minWidth: 0, overflow: 'hidden' }}>
                  <Text
                    size="xs"
                    style={{
                      fontSize: 11,
                      flexShrink: 0,
                      color: active ? cfg.dimmedColor : 'var(--mantine-color-dimmed)',
                    }}
                  >
                    {formatDateTimeIso(new Date(n.createdAt))}
                  </Text>
                  {(() => {
                    const detail = snippet || cleanExcerpt(n.content, n.title);
                    if (!detail) return null;
                    return (
                      <>
                        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                          ·
                        </Text>
                        <Text
                          size="xs"
                          truncate
                          c={active ? undefined : 'dimmed'}
                          style={{ color: active ? cfg.dimmedColor : undefined, minWidth: 0, flex: 1 }}
                        >
                          <HighlightText text={detail} tokens={searchTokens} />
                        </Text>
                      </>
                    );
                  })()}
                </Group>
                )}
              </Card>
            );
          })}
        </Stack>
      </ScrollArea>
    );
  }

  if (tree.length === 0) {
    return (
      <Stack align="center" justify="center" h="100%" gap="xs" p="xl">
        <Text c="dimmed" size="sm">
          노트가 없습니다.
        </Text>
        <Text size="xs" c="dimmed">
          + 버튼으로 새 노트를 만드세요.
        </Text>
      </Stack>
    );
  }

  return (
    <ScrollArea h="100%" type="auto">
      <Stack gap={4} p="xs">
        <Group justify="space-between" align="center" gap={4} wrap="nowrap">
          <Group gap={2} wrap="nowrap">
            {expandableNodes.length > 0 && (
              <>
                <Tooltip label="모든 그룹·하위 노트 접기">
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<IconChevronsUp size={12} />}
                    onClick={collapseAll}
                    styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
                  >
                    모두 접기
                  </Button>
                </Tooltip>
                <Tooltip label="모든 그룹·하위 노트 펼치기">
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<IconChevronsDown size={12} />}
                    onClick={expandAll}
                    styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
                  >
                    모두 펼치기
                  </Button>
                </Tooltip>
              </>
            )}
            {(newNotesCount > 0 || newOnlyFilter) && (
              <>
                <Tooltip label={newOnlyFilter ? '새 항목 필터 해제' : '새 항목만 모아보기'}>
                  <Button
                    size="compact-xs"
                    variant={newOnlyFilter ? 'filled' : 'light'}
                    color="blue"
                    onClick={toggleNewOnlyFilter}
                    styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
                  >
                    NEW {newNotesCount}
                  </Button>
                </Tooltip>
                {newNotesCount > 0 && (
                  <Tooltip label="모든 새 항목 확인 처리">
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<IconChecks size={12} />}
                      onClick={markAllNewAsSeen}
                      styles={{ root: { fontSize: 11, height: 22, paddingLeft: 5, paddingRight: 5 } }}
                    >
                      모두 확인
                    </Button>
                  </Tooltip>
                )}
              </>
            )}
          </Group>
          <Tooltip label={compactDensity ? '기본 2줄 보기로 전환' : '컴팩트 1줄 보기로 전환'}>
            <Button
              size="compact-xs"
              variant={compactDensity ? 'light' : 'subtle'}
              color={compactDensity ? 'blue' : 'gray'}
              leftSection={compactDensity ? <IconList size={12} /> : <IconLayoutList size={12} />}
              onClick={() => setCompactDensity((prev) => !prev)}
              styles={{ root: { fontSize: 11, height: 22, paddingLeft: 6, paddingRight: 6 } }}
            >
              컴팩트 보기
            </Button>
          </Tooltip>
        </Group>
        {tree.map((node, i) => (
          <TreeRow
            key={node.note.id}
            node={node}
            depth={0}
            prevSibling={i > 0}
            isNodeCollapsed={isNodeCollapsed}
            onToggle={toggle}
            compactDensity={compactDensity}
            draggingId={draggingId}
            dropTargetId={dropTargetId}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onDragEnd={handleDragEnd}
            descendantCounts={hierarchy.descendantCounts}
          />
        ))}
      </Stack>
    </ScrollArea>
  );
}
