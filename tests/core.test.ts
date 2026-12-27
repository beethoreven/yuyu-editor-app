import { describe, expect, it, vi } from 'vitest';
import { Autosaver, PREVIOUS_FILE, PROJECT_FILE, type ProjectFolder, loadProject, saveProject } from '../src/core/autosave';
import { History } from '../src/core/history';
import { setKeyframe, transformAt } from '../src/core/keyframes';
import { SECOND, defaultTransform } from '../src/core/model';
import { parseProject, serializeProject } from '../src/core/project_file';
import { formatSrt, parseSrt } from '../src/core/srt';
import { project } from './helpers';

class MemoryFolder implements ProjectFolder {
  files = new Map<string, string>();
  failRename: boolean | string = false;
  writes = 0;
  reads = 0;
  async read(n: string) { this.reads++; return this.files.get(n); }
  async write(n: string, t: string) { this.writes++; this.files.set(n, t); }
  async rename(a: string, b: string) {
    if (this.failRename === true || this.failRename === b) throw new Error('斷電');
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
  const named = (name: string, at = 0) => ({ ...project(), name, modifiedAt: new Date(at).toISOString() });
  it('存到一半失敗不影響原本的檔案，之後會再存', async () => {
    const f = new MemoryFolder();
    await saveProject(f, named('一'));
    const errors: unknown[] = [];
    const saver = new Autosaver(f, (e) => errors.push(e));
    f.failRename = true;
    saver.schedule(named('二'));
    expect(await saver.flush()).toBe(false);
    expect(errors).toHaveLength(1);
    expect(parseProject(f.files.get(PROJECT_FILE)!).name).toBe('一');
    f.failRename = false;
    expect(await saver.flush()).toBe(true);
    expect((await loadProject(f)).project.name).toBe('二');
    saver.stop();
  });
  it('停手 0.4 秒就存，不用等到離開', async () => {
    vi.useFakeTimers();
    try {
      const f = new MemoryFolder();
      const saver = new Autosaver(f, () => {});
      saver.schedule(named('一'));
      await vi.advanceTimersByTimeAsync(399);
      expect(f.files.has(PROJECT_FILE)).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(f.files.has(PROJECT_FILE)).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('每次只寫一份；主檔只有第一次要讀回來檢查，備份一直是上一步', async () => {
    const f = new MemoryFolder();
    await saveProject(f, named('一'));
    const saver = new Autosaver(f, () => {});
    for (const name of ['二', '三']) { saver.schedule(named(name)); await saver.flush(); }
    [f.writes, f.reads] = [0, 0];
    for (const name of ['四', '五', '六']) { saver.schedule(named(name)); await saver.flush(); }
    expect([f.writes, f.reads]).toEqual([3, 0]);
    expect([PROJECT_FILE, PREVIOUS_FILE].map((n) => parseProject(f.files.get(n)!).name)).toEqual(['六', '五']);
    expect([...f.files.keys()].sort()).toEqual([PREVIOUS_FILE, PROJECT_FILE].sort());
  });
  it('兩次改名之間當掉，打開還是最後的內容，之後繼續存', async () => {
    const f = new MemoryFolder();
    const saver = new Autosaver(f, () => {});
    for (const name of ['一', '二']) { saver.schedule(named(name)); await saver.flush(); }
    f.failRename = PROJECT_FILE;
    saver.schedule(named('三'));
    expect(await saver.flush()).toBe(false);
    saver.stop();
    expect(f.files.has(PROJECT_FILE)).toBe(false);
    expect(await loadProject(f)).toMatchObject({ recovered: true, project: { name: '三' } });
    f.failRename = false;
    const next = new Autosaver(f, () => {});
    next.schedule(named('四'));
    expect(await next.flush()).toBe(true);
    expect([PROJECT_FILE, PREVIOUS_FILE].map((n) => parseProject(f.files.get(n)!).name)).toEqual(['四', '二']);
  });
  it('重新打開之後才發現主檔壞掉，存檔不會用它蓋掉好的備份', async () => {
    const f = new MemoryFolder();
    const saver = new Autosaver(f, () => {});
    for (const name of ['一', '二']) { saver.schedule(named(name)); await saver.flush(); }
    f.files.set(PROJECT_FILE, '{"form');
    const next = new Autosaver(f, () => {});
    next.schedule(named('三'));
    await next.flush();
    expect([PROJECT_FILE, PREVIOUS_FILE].map((n) => parseProject(f.files.get(n)!).name)).toEqual(['三', '一']);
  });
  it('寫好了但沒換上去的比較新，就用它並說明；比較舊或壞掉的不管', async () => {
    const f = new MemoryFolder();
    await saveProject(f, named('舊', 1000));
    f.files.set('project.json.tmp', serializeProject(named('新', 2000)));
    expect(await loadProject(f)).toMatchObject({ recovered: true, project: { name: '新' } });
    f.files.set('project.json.tmp', serializeProject(named('更舊', 500)));
    expect(await loadProject(f)).toMatchObject({ recovered: false, project: { name: '舊' } });
    f.files.set('project.json.tmp', '{"form');
    expect(await loadProject(f)).toMatchObject({ recovered: false, project: { name: '舊' } });
  });
  it('停掉之後不再收新的內容，存到一半失敗的也不再重試', async () => {
    vi.useFakeTimers();
    try {
      const f = new MemoryFolder();
      const saver = new Autosaver(f, () => {});
      f.failRename = true;
      saver.schedule(named('一'));
      const saving = saver.flush();
      saver.stop();
      await saving;
      saver.schedule(named('二'));
      f.failRename = false;
      f.files.clear();
      await vi.advanceTimersByTimeAsync(120_000);
      expect([await saver.flush(), f.files.size]).toEqual([true, 0]);
    } finally { vi.useRealTimers(); }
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
it('很長的一行、很多個「<」不會卡住，太大的字幕檔直接拒絕', () => {
  const began = performance.now();
  expect(parseSrt(`1\n00:00:01,000 --> 00:00:02,000\n${'<'.repeat(200_000)}`)).toHaveLength(1);
  expect(parseSrt(`${'1'.repeat(200_000)}\n00:00:01,000 --> 00:00:02,000\n嗨`)).toHaveLength(1);
  expect(performance.now() - began).toBeLessThan(1000);
  expect(() => parseSrt({ length: 20_000_001 } as string)).toThrow('太大');
});
