import { describe, expect, it } from 'vitest';
import { mergeNoteVersions, parseNoteFile, serializeNoteFile } from '../FileVault';
import { createEmptyNote, type Note } from '../Note';

const v = (over: Partial<Note>, body: string) =>
  parseNoteFile('n', serializeNoteFile(createEmptyNote({ id: 'n', title: '제목', createdAt: 1, updatedAt: 1, ...over }), body))!;
const base = v({ todoMeta: { status: 'todo' } }, '본문');

describe('mergeNoteVersions — 앱 저장과 외부 수정이 겹칠 때', () => {
  it('본문은 내가, 상태는 외부에서 바꿨으면 둘 다 살린다', () => {
    const r = mergeNoteVersions(base, v({ todoMeta: { status: 'done' } }, '본문'), v({ todoMeta: { status: 'todo' } }, '내가 쓴 본문'));
    expect(r.merged.todoMeta?.status).toBe('done');
    expect(r.merged.body.trim()).toBe('내가 쓴 본문');
    expect(r.conflict).toBe(false);
  });
  it('제목은 내가, 본문은 외부에서 바꿨으면 둘 다 살린다', () => {
    const r = mergeNoteVersions(base, v({ todoMeta: { status: 'todo' } }, '외부 본문'), v({ title: '내 제목', todoMeta: { status: 'todo' } }, '본문'));
    expect(r.merged.title).toBe('내 제목');
    expect(r.merged.body.trim()).toBe('외부 본문');
    expect(r.conflict).toBe(false);
  });
  it('같은 본문을 양쪽에서 다르게 바꿨으면 내 것을 남기고 충돌로 알린다', () => {
    const r = mergeNoteVersions(base, v({}, '외부'), v({}, '나'));
    expect(r.merged.body.trim()).toBe('나');
    expect(r.conflict).toBe(true);
  });
  it('외부에서 알림을 지운 것도 반영하고 updatedAt은 양쪽보다 크다', () => {
    const reminder = { targetAt: 5, repeat: 'none' as const, dismissed: false };
    const r = mergeNoteVersions(v({ reminder }, 'a'), v({ reminder: null, updatedAt: 90 }, 'a'), v({ reminder, updatedAt: 50 }, 'b'));
    expect(r.merged.reminder).toBeNull();
    expect(r.merged.updatedAt).toBeGreaterThan(90);
  });
});
