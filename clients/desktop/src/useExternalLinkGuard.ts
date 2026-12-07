import { useEffect } from 'react';
import { resolveExternalClick, type ExternalTarget } from './externalLink';

/**
 * 全局拦下外部网站链接的点击，交给调用方处理（确认 → 系统浏览器）。
 *
 * 用捕获阶段挂在 document 上：Markdown 里的 `<a>` 遍布各个浮层，逐个组件挂
 * onClick 既漏又散；而 WebView 的默认导航一旦发生，React 树连同标题栏就没了，
 * 事后补不回来。
 *
 * 原生 `target="_blank"` 在 Wails WebView 里不会开新标签页，所以这里不区分。
 */
export function useExternalLinkGuard(onExternalLink: (target: ExternalTarget) => void): void {
  useEffect(() => {
    const handler = (event: MouseEvent) => {
      const target = resolveExternalClick(event);
      if (!target) return;
      event.preventDefault();
      onExternalLink(target);
    };
    document.addEventListener('click', handler, true);
    return () => document.removeEventListener('click', handler, true);
  }, [onExternalLink]);
}
