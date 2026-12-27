import { toTaiwan } from '../core/chinese';
import { type CaptionItem, SECOND, newId } from '../core/model';
import { Loudness, type SpeechModel, toCues } from '../core/speech';
import { totalDuration } from '../core/timeline';
import { extractSpeech } from '../engine/audio';
import { type ExportSettings, exportVideo } from '../engine/exporter';
import type { SavedFile } from '../platform/platform';
import { addCaptionSets, swapCaptions } from './actions';
import type { Editor, Task } from './store';

/** 使用者按了取消，不是出錯，不用說明。 */
export class Cancelled extends Error {}

/** 輸出和聽寫：進度記在編輯器裡，對話框只負責顯示。按下的那一刻就開始算，連按不會跑兩份。 */
async function run<T>(e: Editor, kind: Task['kind'], step: string, job: (signal: AbortSignal, show: (change: Partial<Task>) => void) => Promise<T>): Promise<T> {
  if (e.task.value || e.closed) throw new Cancelled();
  const control = new AbortController();
  const mine = () => e.task.value?.cancel === cancel;
  const cancel = () => control.abort(new Cancelled());
  e.task.set({ kind, step, ratio: 0, cancel });
  e.platform.awake(true);
  try {
    return await job(control.signal, (change) => { if (mine()) e.task.set({ ...e.task.value!, ...change }); });
  } catch (x) { throw control.signal.aborted ? new Cancelled() : x; } finally { e.platform.awake(false); if (mine()) e.task.set(undefined); }
}

/** 辨識 → 斷句 → 簡轉繁 → 放進字幕軌。回傳加了幾句。target 是要換掉的那一組，'new' 是多加一組。 */
export const recognize = (e: Editor, model: SpeechModel, keep: string[], target: string): Promise<number> => e.hold(run(e, 'recognize', '正在取出聲音', async (signal, show) => {
  const { project } = e;
  const loudness = new Loudness();
  const sound = async function* () {
    for await (const part of extractSpeech(e.pool, project, (ratio) => show({ ratio }), keep)) {
      signal.throwIfAborted();
      loudness.add(part);
      yield part;
    }
    show({ step: '正在聽寫', ratio: 0 });
  };
  const tokens = await e.platform.speech.transcribe(model.id, sound(), (ratio) => show({ step: '正在聽寫', ratio }), signal);
  signal.throwIfAborted();
  const cues = toCues(tokens, loudness.quiet(0.08 * SECOND));
  if (!cues.length) throw new Error('沒有聽到說話的聲音');
  const lines = toTaiwan(cues.map((c) => c.text));
  const end = totalDuration(project);
  const items = cues.filter((c) => c.start < end).map((c, i): CaptionItem => ({
    id: newId(), type: 'caption', text: lines[i], start: c.start, duration: Math.min(c.end, end) - c.start,
  }));
  if (target === 'new') { addCaptionSets(e, [{ name: '', captions: items }]); e.say(`加好了 ${items.length} 句字幕`); } else swapCaptions(e, target, items);
  return items.length;
}));

/** 回傳存到哪裡；選存檔位置時取消就是 undefined。 */
export const exportTo = (e: Editor, settings: ExportSettings): Promise<SavedFile | undefined> => e.hold(run(e, 'export', '正在輸出', async (signal, show) => {
  const { project } = e;
  const target = await e.platform.saveVideo(`${project.name}.mp4`);
  if (!target) return undefined;
  if (signal.aborted) { await target.writer.abort(); signal.throwIfAborted(); }
  const began = performance.now();
  let shown = 0;
  await exportVideo(project, settings, e.pool, target.writer, (ratio) => {
    const now = performance.now();
    if (now - shown < 200 && ratio < 1) return;
    shown = now;
    const spent = (now - began) / 1000;
    show({ ratio, left: spent > 2 ? (spent / ratio) * (1 - ratio) : undefined });
  }, signal);
  return target.saved;
}));
