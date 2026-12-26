import { describe, expect, it } from 'vitest';
import { Autosaver, PREVIOUS_FILE, PROJECT_FILE, type ProjectFolder, loadProject, saveProject } from '../src/core/autosave';
import { History } from '../src/core/history';
import { setKeyframe, transformAt } from '../src/core/keyframes';
import { SECOND, defaultTransform } from '../src/core/model';
import { parseProject, serializeProject } from '../src/core/project_file';
import { formatSrt, parseSrt } from '../src/core/srt';
import { project } from './helpers';

class MemoryFolder implements ProjectFolder {
  files = new Map<string, string>();
  failRename = false;
  writes = 0;
  async read(n: string) { return this.files.get(n); }
  async write(n: string, t: string) { this.writes++; this.files.set(n, t); }
  async rename(a: string, b: string) {
    if (this.failRename) throw new Error('斷電');
    this.files.set(b, this.files.get(a)!);
    this.files.delete(a);
  }
}

describe('專案檔', () => {
  it('存了再讀內容相同', () => {
    const p = project(['a', 10]);
    expect(parseProject(serializeProject(p))).toEqual(p);
  });
  it('舊版本逐步升級', () => {
    const text = JSON.stringify({ ...project(['a', 1]), version: 1, name: '舊' });
    const steps = { 1: (r: any) => ({ ...r, name: r.name + '1' }), 2: (r: any) => ({ ...r, name: r.name + '2' }) };
    expect(parseProject(text, steps, 3)).toMatchObject({ version: 3, name: '舊12' });
  });
  it('拒絕較新的版本、壞檔與別的檔案', () => {
    expect(() => parseProject('{"format":"yuyu-editor","version":99}')).toThrow('更新 App');
    expect(() => parseProject('{"format":')).toThrow('不完整');
    expect(() => parseProject('{}')).toThrow('不是');
  });
});

describe('自動儲存', () => {
  it('主檔壞掉時用上一份復原', async () => {
    const f = new MemoryFolder();
    await saveProject(f, { ...project(), name: '一' });
    await saveProject(f, { ...project(), name: '二' });
    f.files.set(PROJECT_FILE, '{"form');
    expect(await loadProject(f)).toMatchObject({ recovered: true, project: { name: '一' } });
    await saveProject(f, { ...project(), name: '三' });
    expect(parseProject(f.files.get(PREVIOUS_FILE)!).name).toBe('一');
  });
  it('存到一半失敗不影響原本的檔案，之後會再存', async () => {
    const f = new MemoryFolder();
    await saveProject(f, { ...project(), name: '一' });
    const errors: unknown[] = [];
    const saver = new Autosaver(f, (e) => errors.push(e));
    f.failRename = true;
    saver.schedule({ ...project(), name: '二' });
    expect(await saver.flush()).toBe(false);
    expect(errors).toHaveLength(1);
    expect((await loadProject(f)).project.name).toBe('一');
    f.failRename = false;
    expect(await saver.flush()).toBe(true);
    expect((await loadProject(f)).project.name).toBe('二');
  });
});

it('連續拖曳只算一步復原', () => {
  const h = new History(0);
  h.push(1, '音量'); h.push(2, '音量'); h.settle(); h.push(3, '音量');
  h.undo();
  expect(h.current).toBe(2);
  h.undo();
  expect(h.current).toBe(0);
  h.redo();
  expect(h.current).toBe(2);
  h.push(9);
  expect(h.canRedo).toBe(false);
});

it('關鍵影格在範圍內補間，範圍外維持頭尾的值', () => {
  let k = setKeyframe([], 2 * SECOND, { x: 1 });
  k = setKeyframe(k, 0, { x: 0 });
  const x = (t: number) => transformAt(defaultTransform(), k, t * SECOND).x;
  expect([x(-1), x(0), x(1), x(2), x(5)]).toEqual([0, 0, 0.5, 1, 1]);
  expect(transformAt(defaultTransform(), k, SECOND).scale).toBe(1);
});

it('SRT 匯出再匯入相同，也吃得下 BOM、CRLF 與標籤', () => {
  const cues = [{ start: 1_500_000, end: 3_661_042_000, text: '你好\n第二行' }];
  expect(parseSrt(formatSrt(cues))).toEqual(cues);
  expect(parseSrt('\uFEFF1\r\n00:00:01,000 --> 00:00:02.5\r\n<i>嗨</i>\r\n\r\n')).toEqual([{ start: 1e6, end: 2.5e6, text: '嗨' }]);
});
