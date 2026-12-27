import { Check, Download, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { SPEECH_MODELS, type SpeechModel } from '../core/speech';
import type { Platform } from '../platform/platform';
import { readSettings, saveSettings } from './settings';
import { Signal, useSignal } from './signal';

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** 正在下載的進度。下載在背後跑，關掉設定再打開還看得到、也能取消，所以不放在元件裡。 */
const loading = new Signal<Record<string, number>>({});
/** 每次下載結束加一，開著的畫面才知道要重查。 */
const finished = new Signal(0);
const failure = new Signal<string | undefined>(undefined);
export const downloadingModel = (): boolean => Object.keys(loading.value).length > 0;

async function download(platform: Platform, id: string): Promise<void> {
  if (id in loading.value) return;
  failure.set(undefined);
  loading.set({ ...loading.value, [id]: 0 });
  platform.awake(true);
  try {
    await platform.speech.download(id, (r) => loading.set({ ...loading.value, [id]: r }));
  } catch (e) { if ((e as Error).message !== '已取消') failure.set((e as Error).message); } finally {
    platform.awake(false);
    const { [id]: _, ...rest } = loading.value;
    loading.set(rest);
    finished.set(finished.value + 1);
  }
}

/** 選語音模型；第一次用要先下載，下載前就看得到大小。 */
export function SpeechModels({ platform, onReady }: { platform: Platform; onReady?(model: SpeechModel | undefined): void }) {
  const [chosen, setChosen] = useState(() => readSettings().speechModel ?? (platform.kind === 'desktop' ? 'breeze-25' : 'small'));
  const [installed, setInstalled] = useState<string[]>();
  const [asking, setAsking] = useState<string>();
  const [error, setError] = useState<string>();
  const [progress, done, failed] = [useSignal(loading), useSignal(finished), useSignal(failure)];
  const refresh = useCallback(async () => {
    setError(undefined);
    try {
      const list = await platform.speech.installed();
      setInstalled(list);
      return list;
    } catch (e) { setError((e as Error).message); return undefined; }
  }, [platform]);
  useEffect(() => { void refresh(); }, [refresh, done]);
  // 畫面重新載入過的話，接回原生層還在跑的下載。
  useEffect(() => { void platform.speech.downloading().then((now) => { for (const id of Object.keys(now)) void download(platform, id); }, () => {}); }, [platform]);
  useEffect(() => { onReady?.(installed?.includes(chosen) ? SPEECH_MODELS.find((m) => m.id === chosen) : undefined); }, [chosen, installed, onReady]);

  const choose = (id: string) => { setChosen(id); saveSettings({ speechModel: id }); };
  const remove = async (m: SpeechModel) => {
    setAsking(undefined);
    try { await platform.speech.remove(m.id); } catch (e) { setError((e as Error).message); return; }
    const left = await refresh();
    // 刪掉的剛好是正在用的，就換成另一個已經下載的。
    if (m.id === chosen && left?.length && !left.includes(m.id)) choose(left[0]);
  };
  return (
    <div className="models" role="radiogroup" aria-label="語音模型">
      {(error ?? failed) && <p className="notice" role="alert">{error ?? failed}</p>}
      {error && !installed && <button className="button small" onClick={() => void refresh()}>再試一次</button>}
      {SPEECH_MODELS.map((m) => {
        const [has, ratio] = [installed?.includes(m.id), progress[m.id]];
        return (
          <div key={m.id} className={`model${chosen === m.id ? ' on' : ''}`}>
            <button className="model-pick" role="radio" aria-checked={chosen === m.id} onClick={() => choose(m.id)}>
              <i>{chosen === m.id && <Check size={13} strokeWidth={3.5} />}</i><span><b>{m.name}</b><small>{m.note}</small><small>{has ? `已下載，占 ${size(m.bytes)}` : size(m.bytes)}</small></span>
            </button>
            {ratio !== undefined
              ? <button className="button small" onClick={() => platform.speech.cancelDownload(m.id)}><X size={16} />{Math.round(ratio * 100)}%</button>
              : has
                ? asking === m.id
                  ? <span className="row"><button className="button small" onClick={() => setAsking(undefined)}>不刪</button><button className="button small danger" aria-label={`確定刪除${m.name}`} onClick={() => void remove(m)}>確定刪除</button></span>
                  : <button className="button small" aria-label={`刪除${m.name}`} onClick={() => setAsking(m.id)}>刪除</button>
                : installed && <button className="button small" aria-label={`下載${m.name}`} onClick={() => void download(platform, m.id)}><Download size={16} />下載</button>}
          </div>
        );
      })}
    </div>
  );
}
