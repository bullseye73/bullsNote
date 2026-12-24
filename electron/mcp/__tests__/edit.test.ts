import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
// @ts-expect-error — 의존성 없는 CommonJS 모듈 (MCP 서버 전용)
import server from '../server.js';
// @ts-expect-error — 의존성 없는 CommonJS 모듈 (MCP 서버 전용)
import todos from '../todos.js';
import { parseNoteFile, serializeNoteFile } from '../../../src/model/FileVault';
import { createEmptyNote, type Note, type TodoStatus } from '../../../src/model/Note';
import {
  STATUS_TO_GROUP_ID,
  TODO_PROJECT_ID,
  getEffectiveTodoStatus,
  syncTodoStatusToSourceNote,
} from '../../../src/model/TodoService';

const { callTool, TOOLS } = server;

let root = '';
const prevVault = process.env.BULLSNOTE_VAULT;

const put = (note: Note, body = '') => fs.writeFile(path.join(root, `${note.id}.md`), serializeNoteFile(note, body));
const get = async (id: string) => parseNoteFile(id, await fs.readFile(path.join(root, `${id}.md`), 'utf8'))!;
const sidecar = async () => JSON.parse(await fs.readFile(path.join(root, '.bullsnote.json'), 'utf8'));

function todo(id: string, status: TodoStatus = 'todo', over: Partial<Note> = {}): Note {
  return createEmptyNote({
    id,
    title: id,
    projectId: TODO_PROJECT_ID,
    parentId: STATUS_TO_GROUP_ID[status],
    updatedAt: 1000,
    ...over,
    todoMeta: { status, ...(over.todoMeta || {}) } as Note['todoMeta'],
  });
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bullsnote-mcp-'));
  process.env.BULLSNOTE_VAULT = root;
  await fs.writeFile(
    path.join(root, '.bullsnote.json'),
    JSON.stringify({ migratedLs: true, projects: [{ id: 'p1', name: '업무' }], histories: { other: [] } }),
  );
});

afterEach(async () => {
  if (prevVault === undefined) delete process.env.BULLSNOTE_VAULT;
  else process.env.BULLSNOTE_VAULT = prevVault;
  await fs.rm(root, { recursive: true, force: true });
});

describe('도구 목록', () => {
  it('찾기·읽기·수정·할일 수정·완료 도구를 제공한다', () => {
    const names = TOOLS.map((t: { name: string }) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['search_notes', 'read_note', 'update_note', 'update_todo', 'complete_todo']),
    );
  });
});

describe('search_notes', () => {
  beforeEach(async () => {
    await put(createEmptyNote({ id: 'n1', title: '회의록', projectId: 'p1', updatedAt: 10 }), '예산 검토 내용');
    await put(createEmptyNote({ id: 'n2', title: '예산 계획', projectId: 'p1', updatedAt: 5 }), '본문');
    await put(todo('t1', 'todo', { title: '예산 제출' }));
    await put(createEmptyNote({ id: 'todo-group-todo', title: '예산 그룹', projectId: TODO_PROJECT_ID, systemGroupType: 'todo' }));
  });

  it('제목 일치를 먼저, id와 함께 돌려주고 시스템 그룹은 뺀다', async () => {
    const out: string = await callTool('search_notes', { query: '예산' });
    expect(out).not.toContain('todo-group-todo');
    for (const id of ['n1', 'n2', 't1']) expect(out).toContain(`id: ${id}`);
    expect(out.indexOf('id: n2')).toBeLessThan(out.indexOf('id: n1'));
  });

  it('여러 단어는 모두 들어 있는 것만 찾는다', async () => {
    const out: string = await callTool('search_notes', { query: '예산 검토' });
    expect(out).toContain('id: n1');
    expect(out).not.toContain('id: n2');
  });

  it('macOS 자소 분리(NFD) 검색어도 찾는다', async () => {
    expect(await callTool('search_notes', { query: '회의록'.normalize('NFD') })).toContain('id: n1');
  });

  it('type으로 할일만 찾는다', async () => {
    const out: string = await callTool('search_notes', { query: '예산', type: 'todo' });
    expect(out).toContain('id: t1');
    expect(out).not.toContain('id: n2');
  });

  it('limit만큼만 보여주고 전체 개수를 알린다', async () => {
    const out: string = await callTool('search_notes', { query: '예산', limit: 1 });
    expect(out.match(/id: /g)).toHaveLength(1);
    expect(out).toContain('3');
  });
});

describe('read_note', () => {
  it('본문과 수정에 쓸 updatedAt을 돌려준다', async () => {
    await put(createEmptyNote({ id: 'n1', title: '회의록', projectId: 'p1', updatedAt: 10 }), '# 안건\n\n- 하나');
    const out: string = await callTool('read_note', { id: 'n1' });
    expect(out).toContain('회의록');
    expect(out).toContain('업무');
    expect(out).toContain('updatedAt: 10');
    expect(out).toContain('# 안건\n\n- 하나');
  });

  it('없는 id와 폴더를 벗어나는 id는 거절한다', async () => {
    await expect(callTool('read_note', { id: 'nope' })).rejects.toThrow('찾을 수 없');
    await expect(callTool('read_note', { id: '../secret' })).rejects.toThrow('id');
  });

  it('심볼릭 링크는 읽지 않는다', async () => {
    const outside = path.join(os.tmpdir(), `outside-${process.pid}.md`);
    await fs.writeFile(outside, serializeNoteFile(createEmptyNote({ id: 'ln', title: 'x' }), '비밀'));
    await fs.symlink(outside, path.join(root, 'ln.md'));
    await expect(callTool('read_note', { id: 'ln' })).rejects.toThrow('찾을 수 없');
    await fs.rm(outside);
  });
});

describe('update_note', () => {
  const rich = createEmptyNote({
    id: 'n1',
    title: '회의록',
    projectId: 'p1',
    color: 'mint',
    pinned: true,
    favorite: true,
    parentId: 'parent',
    updatedAt: 10,
    createdAt: 5,
    comments: [{ id: 'c', content: '댓글', createdAt: 1, updatedAt: 1 }],
    attachments: [{ id: 'a', name: 'f', size: 1, type: 't', storagePath: 's', url: 'u', createdAt: 1 }],
  });
  beforeEach(() => put(rich, '첫 줄\n\n둘째 줄'));

  it('본문을 바꿔도 고정·즐겨찾기·댓글·첨부·부모는 그대로다', async () => {
    await callTool('update_note', { id: 'n1', content: '새 본문 #태그', baseUpdatedAt: 10 });
    const n = await get('n1');
    expect(n.body.trim()).toBe('새 본문 #태그');
    expect(n).toMatchObject({
      title: '회의록', color: 'mint', pinned: true, favorite: true, parentId: 'parent', createdAt: 5,
      comments: rich.comments, attachments: rich.attachments, tags: ['태그'],
    });
    expect(n.updatedAt).toBeGreaterThan(10);
  });

  it('전체 교체는 baseUpdatedAt이 없거나 오래되면 거절하고 파일을 두지 않고 바꾸지 않는다', async () => {
    await expect(callTool('update_note', { id: 'n1', content: 'x' })).rejects.toThrow('baseUpdatedAt');
    await expect(callTool('update_note', { id: 'n1', content: 'x', baseUpdatedAt: 9 })).rejects.toThrow('read_note');
    expect((await get('n1')).body).toContain('둘째 줄');
  });

  it('덧붙이기', async () => {
    await callTool('update_note', { id: 'n1', append: '셋째 줄' });
    expect((await get('n1')).body.trim()).toBe('첫 줄\n\n둘째 줄\n\n셋째 줄');
  });

  it('일부 문구만 바꾼다 ($ 기호도 글자 그대로)', async () => {
    await callTool('update_note', { id: 'n1', oldText: '둘째', newText: '$& 2' });
    expect((await get('n1')).body.trim()).toBe('첫 줄\n\n$& 2 줄');
  });

  it('찾는 문구가 없거나 여러 곳이면 거절한다', async () => {
    await expect(callTool('update_note', { id: 'n1', oldText: '없음', newText: 'a' })).rejects.toThrow('찾을 수 없');
    await expect(callTool('update_note', { id: 'n1', oldText: '줄', newText: 'a' })).rejects.toThrow('2곳');
  });

  it('제목만 바꾸면 본문은 그대로다', async () => {
    await callTool('update_note', { id: 'n1', title: '새 제목' });
    const n = await get('n1');
    expect(n.title).toBe('새 제목');
    expect(n.body.trim()).toBe('첫 줄\n\n둘째 줄');
  });

  it('바꿀 내용이 없거나 수정 방식을 섞으면 거절한다', async () => {
    await expect(callTool('update_note', { id: 'n1' })).rejects.toThrow();
    await expect(callTool('update_note', { id: 'n1', append: 'a', oldText: '첫', newText: 'b' })).rejects.toThrow('하나');
    await expect(callTool('update_note', { id: 'n1', content: '  ', baseUpdatedAt: 10 })).rejects.toThrow('비어');
  });

  it('수정 전 내용을 앱의 기록(히스토리)에 남긴다', async () => {
    await callTool('update_note', { id: 'n1', append: '추가' });
    const s = await sidecar();
    expect(s.histories.n1[0]).toMatchObject({ title: '회의록', content: '첫 줄\n\n둘째 줄' });
    expect(s.histories.other).toEqual([]);
    expect(s.projects).toEqual([{ id: 'p1', name: '업무' }]);
  });

  it('이미지 링크가 빠지면 알려준다', async () => {
    await put(rich, '![그림](assets/n1-abc.png)');
    const out = await callTool('update_note', { id: 'n1', content: '글만', baseUpdatedAt: 10 });
    expect(out).toContain('assets/n1-abc.png');
  });

  it('할일과 시스템 그룹은 거절한다', async () => {
    await put(todo('t1'));
    await put(createEmptyNote({ id: 'todo-group-todo', title: 'To Do', projectId: TODO_PROJECT_ID, systemGroupType: 'todo' }));
    await expect(callTool('update_note', { id: 't1', title: 'a' })).rejects.toThrow('update_todo');
    await expect(callTool('update_todo', { id: 'todo-group-todo', title: 'a' })).rejects.toThrow('그룹');
  });
});

describe('update_todo', () => {
  const at = (d: string, h: number, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`).getTime();
  const due = (over = {}) =>
    todo('t1', 'todo', {
      reminder: { targetAt: at('2099-03-02', 15), repeat: 'weekly', dismissed: false, calendarEventId: 'ev', syncToCalendar: true },
      todoMeta: { status: 'todo', startDate: '2099-03-02', dueDate: '2099-03-02', durationDays: 1, useWorkingDays: false, progress: 30, gtask: { taskId: 'g', listId: 'l', title: 't1', due: null, completed: false } },
      ...over,
    });

  it('마감일을 바꾸면 알림도 같은 시각으로 옮기고 연동 정보는 지킨다', async () => {
    await put(due());
    await callTool('update_todo', { id: 't1', dueDate: '2099-03-05' });
    const n = await get('t1');
    expect(n.todoMeta).toMatchObject({ dueDate: '2099-03-05', startDate: '2099-03-02', durationDays: 4, progress: 30, gtask: { taskId: 'g' } });
    expect(n.reminder).toMatchObject({ targetAt: at('2099-03-05', 15), repeat: 'weekly', calendarEventId: 'ev', dismissed: false });
  });

  it('시작일보다 앞당기면 시작일도 맞춘다', async () => {
    await put(due());
    await callTool('update_todo', { id: 't1', dueDate: '2099-03-01' });
    expect((await get('t1')).todoMeta).toMatchObject({ startDate: '2099-03-01', dueDate: '2099-03-01', durationDays: 1 });
  });

  it('영업일 기준 할일은 소요일을 비워 앱이 다시 계산하게 한다', async () => {
    await put(due({ todoMeta: { status: 'todo', startDate: '2099-03-02', dueDate: '2099-03-02', durationDays: 1 } }));
    await callTool('update_todo', { id: 't1', dueDate: '2099-03-12' });
    expect((await get('t1')).todoMeta?.durationDays).toBeNull();
  });

  it('시각만 바꾼다', async () => {
    await put(due());
    await callTool('update_todo', { id: 't1', time: '18:30' });
    expect((await get('t1')).reminder?.targetAt).toBe(at('2099-03-02', 18, 30));
  });

  it('일정 없는 할일에 날짜를 주면 09:00 알림, 시각만 주면 거절', async () => {
    await put(todo('t1'));
    await expect(callTool('update_todo', { id: 't1', time: '10:00' })).rejects.toThrow('dueDate');
    await callTool('update_todo', { id: 't1', dueDate: '2099-03-05' });
    const n = await get('t1');
    expect(n.reminder?.targetAt).toBe(at('2099-03-05', 9));
    expect(n.todoMeta).toMatchObject({ startDate: '2099-03-05', dueDate: '2099-03-05' });
  });

  it('dueDate를 "없음"으로 보내면 일정과 알림을 지운다', async () => {
    await put(due());
    await callTool('update_todo', { id: 't1', dueDate: '없음' });
    const n = await get('t1');
    expect(n.reminder).toBeNull();
    expect(n.todoMeta).toMatchObject({ startDate: null, dueDate: null });
    await expect(callTool('update_todo', { id: 't1', dueDate: '없음', time: '10:00' })).rejects.toThrow();
  });

  it('빈 dueDate는 실수로 일정을 지우지 않도록 거절한다', async () => {
    await put(due());
    await expect(callTool('update_todo', { id: 't1', dueDate: '' })).rejects.toThrow('없음');
  });

  it('제목과 메모를 바꾸고, 원본 노트 링크가 있는 머리말은 남긴다', async () => {
    await put(due(), '**📌 원본 노트:** [📄 회의](#note-src)\n\n***\n\n### 📝 세부 내용 및 작업 메모\n\n옛 메모');
    await callTool('update_todo', { id: 't1', title: '새 제목', memo: '새 메모' });
    const n = await get('t1');
    expect(n.title).toBe('새 제목');
    expect(n.body).toContain('#note-src');
    expect(n.body).toContain('새 메모');
    expect(n.body).not.toContain('옛 메모');
  });

  it('상태를 진행 중으로 바꾸면 그룹도 옮긴다', async () => {
    await put(due());
    await callTool('update_todo', { id: 't1', status: 'doing' });
    const n = await get('t1');
    expect(n.parentId).toBe(STATUS_TO_GROUP_ID.doing);
    expect(n.todoMeta?.status).toBe('doing');
  });

  it('잘못된 상태와 일반 노트는 거절한다', async () => {
    await put(due());
    await put(createEmptyNote({ id: 'n1', title: 'n', projectId: 'p1' }));
    await expect(callTool('update_todo', { id: 't1', status: '끝' })).rejects.toThrow('status');
    await expect(callTool('update_todo', { id: 'n1', title: 'a' })).rejects.toThrow('update_note');
    await expect(callTool('complete_todo', { id: 'n1' })).rejects.toThrow('할일');
  });
});

describe('complete_todo', () => {
  const src = createEmptyNote({ id: 'src', title: '회의', projectId: 'p1', updatedAt: 1000 });

  it('하위 할일까지 완료하고 원본 노트 체크박스를 체크한다', async () => {
    await put(src, '* [ ] **보고서** 작성\n  * [ ] 초안\n* [ ] 다른 일\n\n```\n* [ ] 초안\n```');
    await put(todo('p', 'todo', { title: '보고서 작성', todoMeta: { status: 'todo', sourceNoteId: 'src' } }));
    await put(todo('c', 'todo', { title: '초안', parentId: 'p', todoMeta: { status: 'todo', sourceNoteId: 'src' } }));
    await callTool('complete_todo', { id: 'p' });
    const [p, c, s] = [await get('p'), await get('c'), await get('src')];
    expect(p.parentId).toBe(STATUS_TO_GROUP_ID.done);
    expect(p.todoMeta?.status).toBe('done');
    expect(p.todoMeta?.completedAt).toBeGreaterThan(1000);
    expect(c.parentId).toBe('p');
    expect(c.todoMeta?.status).toBe('done');
    expect(s.body).toMatch(/^\* \[x\] \*\*보고서\*\* 작성 \(완료: \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/m);
    expect(s.body).toMatch(/^ {2}\* \[x\] 초안 \(완료: /m);
    expect(s.body).toContain('* [ ] 다른 일');
    expect(s.body).toContain('```\n* [ ] 초안\n```');
    expect(s.updatedAt).toBeGreaterThan(1000);
  });

  it('앱에서 완료했을 때와 같은 상태·그룹·색을 만든다', async () => {
    const notes = [todo('p'), todo('c', 'todo', { parentId: 'p' }), todo('x')];
    for (const n of notes) await put(n);
    const app = syncTodoStatusToSourceNote(notes[0], 'done', notes).updatedNotes;
    await callTool('complete_todo', { id: 'p' });
    for (const a of app) {
      const m = await get(a.id);
      expect({ parentId: m.parentId, color: m.color, status: m.todoMeta?.status }).toEqual({
        parentId: a.parentId, color: a.color, status: a.todoMeta?.status,
      });
    }
  });

  it('이미 완료된 할일은 파일을 건드리지 않는다', async () => {
    await put(todo('t1', 'done', { todoMeta: { status: 'done', completedAt: 5 } }));
    const before = await fs.readFile(path.join(root, 't1.md'), 'utf8');
    expect(await callTool('complete_todo', { id: 't1' })).toContain('이미');
    expect(await fs.readFile(path.join(root, 't1.md'), 'utf8')).toBe(before);
  });

  it('완료를 되돌리면 원본 체크박스와 완료 시각도 되돌린다', async () => {
    await put(src, '* [ ] 할 일');
    await put(todo('t1', 'todo', { title: '할 일', todoMeta: { status: 'todo', sourceNoteId: 'src' } }));
    await callTool('complete_todo', { id: 't1' });
    await callTool('update_todo', { id: 't1', status: 'todo' });
    expect((await get('src')).body.trim()).toBe('* [ ] 할 일');
    expect((await get('t1')).todoMeta?.completedAt).toBeNull();
  });

  it('완료한 할일은 list_today의 할 일에서 빠지고, 남은 할 일은 id가 보인다', async () => {
    const today = todos.toIsoDate(new Date());
    await put(todo('t1', 'todo', { title: '하나', todoMeta: { status: 'todo', dueDate: today } }));
    await put(todo('t2', 'todo', { title: '둘', todoMeta: { status: 'todo', dueDate: today } }));
    await callTool('complete_todo', { id: 't1' });
    const out: string = await callTool('list_today', {});
    expect(out).toContain('오늘 할 일 (1개)');
    expect(out).toContain('id: t2');
  });
});

describe('유효 상태 판정', () => {
  it('부모 할일이 To Do 그룹에 있어도 완료된 하위 할일은 앱처럼 완료로 본다', () => {
    const notes = [todo('p'), todo('c', 'done', { parentId: 'p', todoMeta: { status: 'done', dueDate: '2026-11-12' } })];
    expect(getEffectiveTodoStatus(notes[1], notes)).toBe('done');
    expect(todos.todayBoard(notes, '2026-11-12').tasks).toEqual([]);
  });
});

describe('경계 사례 (교차 검토)', () => {
  const raw = (id: string) => fs.readFile(path.join(root, `${id}.md`), 'utf8');

  /** 실제 서버 프로세스에 요청을 한꺼번에 보내고 응답을 모은다 */
  const runServer = (calls: Array<{ name: string; arguments: unknown }>) =>
    new Promise<Array<{ isError: boolean; text: string }>>((resolve, reject) => {
      const child = spawn(process.execPath, [path.resolve('electron/mcp/server.js')], {
        env: { ...process.env, BULLSNOTE_VAULT: root },
      });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('error', reject);
      child.on('close', () =>
        resolve(
          out.trim().split('\n').map((l) => {
            const { result } = JSON.parse(l);
            return { isError: result.isError, text: result.content[0].text };
          }),
        ),
      );
      child.stdin.end(calls.map((params, id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params })).join('\n') + '\n');
    });

  it('서버 프로세스 둘이 같은 노트와 다른 노트를 동시에 고쳐도 내용과 기록이 남는다', async () => {
    for (const id of ['same', 'a', 'b']) await put(createEmptyNote({ id, title: id, projectId: 'p1' }), '처음');
    const calls = (who: string) =>
      Array.from({ length: 10 }, (_, i) => [
        { name: 'update_note', arguments: { id: 'same', append: `<${who}${i}>` } },
        { name: 'update_note', arguments: { id: who, append: `<${i}>` } },
      ]).flat();
    const results = (await Promise.all([runServer(calls('a')), runServer(calls('b'))])).flat();
    expect(results.filter((r) => r.isError)).toEqual([]);
    const body = (await get('same')).body;
    for (const who of ['a', 'b']) for (let i = 0; i < 10; i++) expect(body).toContain(`<${who}${i}>`);
    const { histories } = await sidecar();
    expect([histories.same.length, histories.a.length, histories.b.length]).toEqual([20, 10, 10]);
    expect((await fs.readdir(root)).filter((n) => n.includes('.lock') || n.endsWith('.tmp'))).toEqual([]);
  }, 20_000);

  it('비정상 종료로 남은 오래된 잠금은 치우고 진행한다', async () => {
    await put(createEmptyNote({ id: 'n1', title: 'n', projectId: 'p1' }), '처음');
    const lock = path.join(root, '.bullsnote-mcp.lock');
    await fs.writeFile(lock, 'dead');
    await fs.utimes(lock, new Date(0), new Date(0));
    await callTool('update_note', { id: 'n1', append: '추가' });
    expect((await get('n1')).body).toContain('추가');
    await expect(fs.access(lock)).rejects.toThrow();
  });

  it('여러 파일 중 하나라도 저장하지 못하면 앞서 쓴 파일을 되돌린다', async () => {
    await put(todo('p'));
    await put(todo('c', 'todo', { parentId: 'p' }));
    const before = await raw('p');
    const rename = fs.rename;
    fs.rename = (async (from: string, to: string) => {
      if (to.endsWith('c.md')) throw new Error('디스크 오류');
      return rename(from, to);
    }) as typeof fs.rename;
    try {
      await expect(callTool('complete_todo', { id: 'p' })).rejects.toThrow('디스크 오류');
    } finally {
      fs.rename = rename;
    }
    expect(await raw('p')).toBe(before);
  });

  it('CRLF 파일과 모르는 항목, 특수한 제목도 깨지지 않는다', async () => {
    const text = serializeNoteFile(createEmptyNote({ id: 'n1', title: 'x', pinned: true }), '하나\n\n---\n\n둘').replace('\n---\n\n하나', '\nclipUrl: "https://e.com"\n---\n\n하나');
    await fs.writeFile(path.join(root, 'n1.md'), text.replace(/\n/g, '\r\n'));
    await callTool('update_note', { id: 'n1', title: '회의: "A\\B" ---\n끝', oldText: '---\n\n둘', newText: '---\n\n셋' });
    const n = await get('n1');
    expect(n).toMatchObject({ title: '회의: "A\\B" --- 끝', pinned: true });
    expect(n.body.trim()).toBe('하나\n\n---\n\n셋');
    expect(await raw('n1')).toContain('clipUrl: "https://e.com"');
  });

  it('사이드카가 깨져 있으면 아무것도 바꾸지 않는다', async () => {
    await put(createEmptyNote({ id: 'n1', title: 'x' }), '본문');
    const before = await raw('n1');
    await fs.writeFile(path.join(root, '.bullsnote.json'), '{ broken');
    await expect(callTool('update_note', { id: 'n1', append: 'a' })).rejects.toThrow();
    expect(await raw('n1')).toBe(before);
    expect(await fs.readFile(path.join(root, '.bullsnote.json'), 'utf8')).toBe('{ broken');
  });

  it('들여쓴 코드로 시작하는 본문의 들여쓰기를 지킨다', async () => {
    await put(createEmptyNote({ id: 'n1', title: 'x' }), '    code();');
    await callTool('update_note', { id: 'n1', append: '끝' });
    expect((await get('n1')).body).toBe('\n    code();\n\n끝');
  });

  it('직접 만든 할일은 메모에 머리말과 같은 제목이 있어도 전체를 바꾼다', async () => {
    await put(todo('t1'), '앞\n\n### 📝 세부 내용 및 작업 메모\n\n옛');
    await callTool('update_todo', { id: 't1', memo: '새 메모' });
    expect((await get('t1')).body.trim()).toBe('새 메모');
  });

  it('부모가 서로를 가리키는 할일도 끝난다', async () => {
    await put(todo('a', 'todo', { parentId: 'b' }));
    await put(todo('b', 'todo', { parentId: 'a' }));
    await callTool('complete_todo', { id: 'a' });
    expect((await get('b')).todoMeta?.status).toBe('done');
  });

  it('아주 긴 줄이 있어도 완료 처리가 느려지지 않는다', async () => {
    await put(createEmptyNote({ id: 'src', title: 's' }), `* [ ] a${' '.repeat(100_000)}b\n${'['.repeat(100_000)}`);
    await put(todo('t1', 'todo', { todoMeta: { status: 'todo', sourceNoteId: 'src' } }));
    const t = Date.now();
    await callTool('complete_todo', { id: 't1' });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('되돌릴 때 그 사이 다른 프로그램이 저장한 내용은 지우지 않는다', async () => {
    await put(todo('p'));
    await put(todo('c', 'todo', { parentId: 'p' }));
    const rename = fs.rename;
    fs.rename = (async (from: string, to: string) => {
      if (to.endsWith('c.md')) {
        await put(todo('p', 'todo', { title: '앱에서 고침' }));
        throw new Error('디스크 오류');
      }
      return rename(from, to);
    }) as typeof fs.rename;
    try {
      await expect(callTool('complete_todo', { id: 'p' })).rejects.toThrow('디스크 오류');
    } finally {
      fs.rename = rename;
    }
    expect((await get('p')).title).toBe('앱에서 고침');
  });

  it('첫 파일을 쓰는 동안 다음 파일이 바뀌면 덮어쓰지 않고 앞 파일을 되돌린다', async () => {
    await put(todo('p'));
    await put(todo('c', 'todo', { parentId: 'p' }));
    const before = await raw('p');
    const rename = fs.rename;
    fs.rename = (async (from: string, to: string) => {
      await rename(from, to);
      if (to.endsWith('p.md')) await put(todo('c', 'todo', { parentId: 'p', title: '앱에서 고침' }));
    }) as typeof fs.rename;
    try {
      await expect(callTool('complete_todo', { id: 'p' })).rejects.toThrow('다시 시도');
    } finally {
      fs.rename = rename;
    }
    expect((await get('c')).title).toBe('앱에서 고침');
    expect(await raw('p')).toBe(before);
  });

  it('주인이 살아 있는 잠금은 60초가 지나도 빼앗지 않고, 죽었으면 바로 치운다', async () => {
    await put(createEmptyNote({ id: 'n1', title: 'n' }), '처음');
    const lock = path.join(root, '.bullsnote-mcp.lock');
    const old = new Date(Date.now() - 61_000);
    await fs.writeFile(lock, JSON.stringify({ host: os.hostname(), pid: process.pid, id: 'x' }));
    await fs.utimes(lock, old, old);
    const waiting = callTool('update_note', { id: 'n1', append: '추가' });
    await new Promise((r) => setTimeout(r, 300));
    expect((await get('n1')).body.trim()).toBe('처음');
    await fs.writeFile(lock, JSON.stringify({ host: os.hostname(), pid: 2 ** 30, id: 'x' }));
    await waiting;
    expect((await get('n1')).body).toContain('추가');
  });

  it('쓰는 도중 잠금을 잃으면 저장하지 않는다', async () => {
    await put(createEmptyNote({ id: 'n1', title: 'n' }), '처음');
    const readdir = fs.readFile;
    const lock = path.join(root, '.bullsnote-mcp.lock');
    fs.readFile = (async (file: string, enc: string) => {
      if (String(file).endsWith('n1.md')) await fs.writeFile(lock, 'other');
      return readdir(file, enc as 'utf8');
    }) as typeof fs.readFile;
    try {
      await expect(callTool('update_note', { id: 'n1', append: '추가' })).rejects.toThrow('다시 시도');
    } finally {
      fs.readFile = readdir;
    }
    expect((await get('n1')).body.trim()).toBe('처음');
    expect((await sidecar()).histories.n1).toBeUndefined();
  });
});
