import { useEffect } from 'react';

/**
 * 弹层打开期间冻结背景页面的滚动。
 *
 * 为什么必须做：弹层本身是 `fixed` 的，但背景文档仍然可以滚。Android 上手指在
 * 弹层内部滚到底之后会继续把滚动链传给文档——弹层没动，背后一屏却被翻走了，
 * 关掉弹层时用户会发现自己站在目录的另一个位置。`overscroll-behavior` 只挡得住
 * 弹性回弹，挡不住这段链式滚动，所以直接把文档的滚动关掉。
 *
 * 用 `documentElement` 而不是 `body`：滚动容器是文档本身，`body { overflow: hidden }`
 * 在部分 Android WebView 上仍然允许文档滚动。
 *
 * 关掉滚动会不会让页面横向抖一下？不会：`index.css` 给 `html` 定了
 * `scrollbar-gutter: stable`，滚动条那一列在 `overflow: hidden` 下照样占位。
 *
 * 用引用计数而不是「各自记住旧值」：详情页可以再叠一层「下载客户端」弹窗，
 * 先关外层再关内层时，记忆式恢复会把文档解锁掉，而里层还开着——背景又能滚了。
 */
let lockCount = 0;
let savedOverflow = '';

export function useBodyScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const root = document.documentElement;
    if (lockCount === 0) {
      savedOverflow = root.style.overflow;
      root.style.overflow = 'hidden';
    }
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) root.style.overflow = savedOverflow;
    };
  }, [active]);
}