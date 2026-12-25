import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { desktop, isDesktop } from '../platform/desktop';
import { App } from './App';
import './theme.css';

const root = createRoot(document.getElementById('root')!);
if (isDesktop()) root.render(<StrictMode><App platform={desktop()} /></StrictMode>);
else root.render(<p className="empty">這個平台還沒有支援</p>);
