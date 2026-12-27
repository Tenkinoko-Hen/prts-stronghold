import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/misansFont.css';
import './css/serif.css';
import './css/base.css';
import './css/shell.css';
import './css/home.css';
import './css/shared.css';
import { initFontScale } from '../shared/fontScale';
import { App } from './App';

// 无线副屏仍由现有广场构建提供，这里只做转发，参数原样带过去；部署在主站域名时不转发，避免跳回自己
const PLAZA_ORIGIN = 'https://plaza.prts325.top';
if (window.location.pathname.replace(/\/+$/, '') === '/companion' && window.location.origin !== PLAZA_ORIGIN) {
  window.location.replace(`${PLAZA_ORIGIN}/companion${window.location.search}${window.location.hash}`);
} else {
  initFontScale();
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
  try { sessionStorage.removeItem('ws-boot'); } catch { /* 隐私模式 */ }
}
