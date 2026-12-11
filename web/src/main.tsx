import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { BootGate } from './boot/BootGate';
import { MotionProvider } from './components/Motion.tsx';
import { LangProvider } from './i18n';
import { ThemeProvider } from '../../theme';
import './index.css';

// 首屏顺序：先确认「谁在访问」「用哪种语言说话」，再渲染页面内容。
// BootGate 在登录态与覆盖文档落地前只画加载画面，并把这两份结果作为下面两个
// Provider 的初始值——所以第一帧就是真实身份与真实译文，不会先画一个游客顶栏
// 再换成用户名。
//
// 主题：`ThemeProvider` 放在闸门之内，只做「设 <html data-theme> + 持久化」。
// `<html>` 上的 data-theme 已由 index.html 静态声明为默认主题，闸门画面本就按
// 当前调色板渲染，切换时也不会闪一下浅色。
//
// MotionProvider 必须包在 App 外层：`LazyMotion strict` 与 `MotionConfig`
// 都是靠 context 下发的，只有位于所有浮层之上才真正生效。
// LangProvider 同样必须包在最外层：语言状态是全局唯一来源，一旦漏包，
// useI18n 会静默退回「永远中文」的默认实现，切换器看起来点了没反应。
createRoot(document.getElementById('root')!).render(
  <BootGate>
    {(state) => (
      <ThemeProvider>
        <LangProvider initialOverrides={state.overrides}>
          <MotionProvider>
            <App initialSession={state.session} />
          </MotionProvider>
        </LangProvider>
      </ThemeProvider>
    )}
  </BootGate>
);
