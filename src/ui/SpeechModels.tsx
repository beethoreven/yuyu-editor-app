import { Check, Download, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { SPEECH_MODELS, type SpeechModel } from '../core/speech';
import type { Platform } from '../platform/platform';
import { readSettings, saveSettings } from './settings';

const size = (bytes: number) => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** 選語音模型；第一次用要先下載，下載前就看得到大小。 */
export function SpeechModels({ platform, onReady }: { platform: Platform; onReady?(model: SpeechModel | undefined): void }) {
  const [chosen, setChosen] = useState(() => readSettings().speechModel ?? (platform.kind === 'desktop' ? 'breeze-25' : 'small'));
  const [installed, setInstalled] = useState<string[]>();
  const [loading, setLoading] = useState<Record<string, number>>({});
  const [asking, setAsking] = useState<string>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => setInstalled(await platform.speech.installed(SPEECH_MODELS)), [platform]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { onReady?.(installed?.includes(chosen) ? SPEECH_MODELS.find((m) => m.id === chosen) : undefined); }, [chosen, installed, onReady]);

  const download = async (m: SpeechModel) => {
    setError(undefined);
    setLoading((l) => ({ ...l, [m.id]: 0 }));
    platform.awake(true);
    try { await platform.speech.download(m, (r) => setLoading((l) => ({ ...l, [m.id]: r }))); } catch (e) { if ((e as Error).message !== '已取消') setError((e as Error).message); } finally { platform.awake(false); }
    setLoading(({ [m.id]: _, ...rest }) => rest);
    await refresh();
  };
  const choose = (id: string) => { setChosen(id); saveSettings({ speechModel: id }); };
  const remove = async (m: SpeechModel) => {
    setAsking(undefined);
    setError(undefined);
    try { await platform.speech.remove(m.id); } catch (e) { setError((e as Error).message); }
    const left = await platform.speech.installed(SPEECH_MODELS);
    setInstalled(left);
    // 刪掉的剛好是正在用的，就換成另一個已經下載的。
    if (m.id === chosen && left.length && !left.includes(m.id)) choose(left[0]);
  };
  return (
    <div className="models" role="radiogroup" aria-label="語音模型">
      {error && <p className="notice" role="alert">{error}</p>}
      {SPEECH_MODELS.map((m) => {
        const [has, ratio] = [installed?.includes(m.id), loading[m.id]];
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
                : installed && <button className="button small" aria-label={`下載${m.name}`} onClick={() => void download(m)}><Download size={16} />下載</button>}
          </div>
        );
      })}
    </div>
  );
}
