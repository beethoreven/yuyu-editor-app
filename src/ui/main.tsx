import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { android } from '../platform/android';
import { desktop, isDesktop } from '../platform/desktop';
import { App } from './App';
import './theme.css';

const root = createRoot(document.getElementById('root')!);
if (isDesktop()) root.render(<StrictMode><App platform={desktop()} /></StrictMode>);
else if (Capacitor.getPlatform() === 'android') root.render(<StrictMode><App platform={android()} /></StrictMode>);
else root.render(<p className="empty">這個平台還沒有支援</p>);
