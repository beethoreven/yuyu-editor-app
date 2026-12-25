import { Check, Download, Trash2, X } from 'lucide-react';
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
  return (
    <div className="models" role="radiogroup" aria-label="語音模型">
      {error && <p className="notice" role="alert">{error}</p>}
      {SPEECH_MODELS.map((m) => {
        const [has, ratio] = [installed?.includes(m.id), loading[m.id]];
        return (
          <div key={m.id} className={`model${chosen === m.id ? ' on' : ''}`}>
            <button className="model-pick" role="radio" aria-checked={chosen === m.id} onClick={() => { setChosen(m.id); saveSettings({ speechModel: m.id }); }}>
              <i>{chosen === m.id && <Check size={13} strokeWidth={3.5} />}</i><span><b>{m.name}</b><small>{m.note}・{size(m.bytes)}</small></span>
            </button>
            {ratio !== undefined
              ? <button className="button small" onClick={() => platform.speech.cancelDownload(m.id)}><X size={16} />{Math.round(ratio * 100)}%</button>
              : has
                ? <button className="icon" aria-label={`刪除${m.name}`} onClick={() => void platform.speech.remove(m.id).then(refresh)}><Trash2 size={18} /></button>
                : installed && <button className="button small" aria-label={`下載${m.name}`} onClick={() => void download(m)}><Download size={16} />下載</button>}
          </div>
        );
      })}
    </div>
  );
}
