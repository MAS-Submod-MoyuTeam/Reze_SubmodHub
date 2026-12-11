import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { MotionProvider } from './components/Motion.tsx';
import { LangProvider } from './i18n';
import { ThemeProvider } from '../../../theme';
import './index.css';

// 与 Web 端一致：ThemeProvider 在最外（设 <html data-theme>），MotionProvider
// 包住 App（context 才覆盖所有浮层），LangProvider 让语言在整棵树上都可用。
//
// `index.html` 已经把 <html data-theme> 静态声明为默认主题，ThemeProvider 只负责
// 读偏好、后续切换与持久化；首帧不会因为等它而闪一下浅色。

/** `index.html` 内联守卫挂在 window 上的启动闸门；老构建里没有这个对象。 */
interface BootGate {
  ready?: Promise<{ blocked?: boolean }>;
  state?: { blocked?: boolean };
}

function mount(): void {
  createRoot(document.getElementById('root')!).render(
    <ThemeProvider>
      <LangProvider>
        <MotionProvider>
          <App />
        </MotionProvider>
      </LangProvider>
    </ThemeProvider>
  );
}

/**
 * 强制更新守卫先跑（见 `index.html` 的 `submodhub-boot-guard`）：它要么放行，要么
 * 已经画好那张跳不过的更新窗口。
 *
 * 被拦下时这里不挂 React，不是为了省事，而是因为「旧前端渲染失败」正是这个窗口要
 * 覆盖的场景——把决定权交回 React，等于让它成为自己失败的受害者。守卫本身不依赖
 * 这个文件：脚本缺失、Promise 抛错、状态读不到，都退回正常挂载（兜底一律放行）。
 */
const gate = (window as unknown as { __SUBMODHUB_BOOT__?: BootGate }).__SUBMODHUB_BOOT__;
const ready = gate && gate.ready ? gate.ready : null;

if (!ready) {
  mount();
} else {
  ready.then(
    (state) => {
      if (!state || !state.blocked) mount();
    },
    () => mount()
  );
}
