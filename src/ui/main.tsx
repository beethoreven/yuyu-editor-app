import { Component, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { android } from '../platform/android';
import { desktop, isDesktop } from '../platform/desktop';
import type { Platform } from '../platform/platform';
import { App } from './App';
import './theme.css';

/** 畫面出錯時至少說得出原因，也回得去，不要整個變空白。 */
class Rescue extends Component<{ platform: Platform; children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { this.props.platform.log(`畫面出錯：${error.stack ?? error.message}`); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="empty" role="alert">
        <h1>畫面出了問題</h1>
        <p>內容會自動存檔，重新打開就能繼續。</p>
        <p className="note">{this.state.error.message}</p>
        <button className="button primary" onClick={() => location.reload()}>回到我的影片</button>
      </main>
    );
  }
}

const root = createRoot(document.getElementById('root')!);
const start = (platform: Platform) => {
  window.addEventListener('error', (e) => platform.log(`程式出錯：${e.error?.stack ?? e.message}`));
  window.addEventListener('unhandledrejection', (e) => platform.log(`程式出錯：${(e.reason as Error)?.stack ?? String(e.reason)}`));
  root.render(<StrictMode><Rescue platform={platform}><App platform={platform} /></Rescue></StrictMode>);
};
if (isDesktop()) start(desktop());
else if (Capacitor.getPlatform() === 'android') start(android());
else root.render(<p className="empty">這個平台還沒有支援</p>);
