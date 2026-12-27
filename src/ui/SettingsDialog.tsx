import { useEffect, useState } from 'react';
import { CREDITS } from '../assets/catalog';
import { CLAUDE_MODELS } from '../core/correct';
import type { Platform } from '../platform/platform';
import { Chips, Dialog } from './controls';
import { PACKAGES } from './packages';
import { SpeechModels } from './SpeechModels';
import { readSettings, saveSettings } from './settings';

export function KeyForm({ platform, onSaved }: { platform: Platform; onSaved(): void }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string>();
  const store = async () => { try { await platform.claude.setKey(key.trim()); onSaved(); } catch (e) { setError((e as Error).message); } };
  return (
    <>
      {error && <p className="notice" role="alert">{error}</p>}
      <form className="key-form" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void store(); }}>
        <input className="field" type="password" autoComplete="off" placeholder="貼上 Claude API 金鑰" aria-label="Claude API 金鑰" value={key} onChange={(e) => setKey(e.target.value)} />
        <button className="button" disabled={!key.trim()}>儲存</button>
      </form>
    </>
  );
}

export function SettingsDialog({ platform, onClose }: { platform: Platform; onClose(): void }) {
  const [page, setPage] = useState<'main' | 'credits'>('main');
  const [model, setModel] = useState(() => readSettings().claudeModel);
  const [hasKey, setHasKey] = useState<boolean>();
  const [error, setError] = useState<string>();
  useEffect(() => { void platform.claude.hasKey().then(setHasKey, (e: Error) => setError(e.message)); }, [platform]);
  const forget = async () => {
    try { await platform.claude.setKey(''); setHasKey(false); setError(undefined); } catch (e) { setError((e as Error).message); }
  };
  if (page === 'credits') return <Dialog title="授權資訊" onClose={() => setPage('main')}><Credits /><div className="row end"><button className="button" onClick={() => setPage('main')}>返回</button></div></Dialog>;
  return (
    <Dialog title="設定" onClose={onClose}>
      <section className="setting"><h3>自動字幕用的語音模型</h3><p className="note">聲音只在這台裝置上處理，不會上傳。</p><SpeechModels platform={platform} /></section>
      <section className="setting">
        <h3>AI 校對字幕</h3>
        <p className="note">用 Claude 找出聽錯的字，填了金鑰才能用。只會送出字幕的文字，影片和聲音不會離開這台裝置。</p>
        {error && <p className="notice" role="alert">{error}</p>}
        {hasKey
          ? <div className="line-between"><span>金鑰已經存好</span><button className="button small" onClick={() => void forget()}>移除</button></div>
          : <KeyForm platform={platform} onSaved={() => setHasKey(true)} />}
        <Chips label="Claude 模型" value={model} options={CLAUDE_MODELS.map((m) => ({ value: m.id, name: `${m.name}（${m.note}）` }))} onChange={(id) => { setModel(id); saveSettings({ claudeModel: id }); }} />
      </section>
      <section className="setting">
        <h3>版本</h3>
        <div className="line-between"><span>{__VERSION__}</span><span className="row">{platform.openLog && <button className="button small" onClick={() => platform.openLog!()}>錯誤紀錄</button>}<button className="button small" onClick={() => platform.openReleases()}>看新版本</button></span></div>
        <p className="note">「看新版本」會用瀏覽器打開下載頁，App 自己不會連線。</p>
      </section>
      <div className="row end"><button className="button" onClick={() => setPage('credits')}>授權資訊</button><button className="button primary" onClick={onClose}>完成</button></div>
    </Dialog>
  );
}
function Credits() {
  return (
    <div className="credits">
      {[...CREDITS, ...PACKAGES].map((c) => (
        <details key={`${c.name}${c.author}`}><summary><b>{c.name}</b><small>{c.author}・{c.license}</small></summary><p>{c.url}</p>{c.text && <pre>{c.text}</pre>}</details>
      ))}
    </div>
  );
}
